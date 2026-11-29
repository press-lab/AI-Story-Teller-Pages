import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { createServer } from "vite";

if (!process.argv.includes("--install")) throw new Error("Pass --install to download the pinned model and runtime into a temporary desktop browser profile.");
const chrome = process.env.VECTOR_BENCH_CHROME || [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find(existsSync);
if (!chrome) throw new Error("Set VECTOR_BENCH_CHROME to a Chromium executable.");

const assetDirectory = process.env.VECTOR_BENCH_ASSETS;
const assetNames = new Set(["config.json", "tokenizer.json", "tokenizer_config.json", "model_quantized.onnx", "ort-wasm-simd-threaded.jsep.mjs", "ort-wasm-simd-threaded.jsep.wasm"]);
const browserScript = String.raw`
import { VectorService } from "/src/retrieval/vectorService.ts";
import { buildContext } from "/src/contextBuilder/contextBuilder.ts";
import { compareLocalContexts } from "/src/providers/localCacheDiagnostics.ts";
import { createDevelopmentAdventure } from "/src/dev/developmentAdventure.ts";
import { createDispatchAdventure } from "/src/dev/dispatchAdventure.ts";

if (new URLSearchParams(location.search).has("localAssets")) {
  const fetchAsset = window.fetch.bind(window);
  window.fetch = (input, options) => {
    const url = new URL(input, location.href);
    if (url.hostname === "huggingface.co" || url.hostname === "cdn.jsdelivr.net") {
      return fetchAsset(new URL("__vector-bench-asset/" + url.pathname.split("/").at(-1), location.href), options);
    }
    return fetchAsset(input, options);
  };
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate) {
  const deadline = performance.now() + 180_000;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error("Benchmark stage timed out.");
    await delay(20);
  }
}
const service = new VectorService();
try {
  service.mount();
  await delay(150);
  const installStart = performance.now();
  await service.install();
  const installMs = performance.now() - installStart;
  if (service.getState().installation !== "installed") throw new Error(service.getState().error || "Install did not complete.");
  const fixtures = [];
  let maxMainThreadDelay = 0;
  const cadence = 25;
  let lastTick = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    maxMainThreadDelay = Math.max(maxMainThreadDelay, now - lastTick - cadence);
    lastTick = now;
  }, cadence);
  const cases = [
    [createDevelopmentAdventure(), [
      ["Nyxa", "The daring young noblewoman's blue flames turn streaky and dark when her temper flares."],
      ["Azula", "Ask about the missing princess whose blue fire is terrifyingly precise and who plays people against each other."],
      ["House Renzan", "An old aristocratic family lost its wealth at the end of the war and wants a marriage into the royal line."],
      ["The Jasmine Dragon", "I need a quiet tea house in the wealthy district of Ba Sing Se where an elder can advise me."],
    ]],
    [createDispatchAdventure(), [
      ["Invisigal", "Who could vanish instantly, then ambush someone up close with whatever weapon was nearby?"],
      ["Malevola", "The towering horned woman can open gateways and take someone else's injuries into her own body."],
      ["Track Star", "Our retired speedster works mission control because his super speed rapidly ages him."],
      ["Shroud", "The masked strategist installed an implant to calculate probabilities and can't handle spontaneous opponents."],
    ]],
  ];
  for (const [adventure, paraphrases] of cases) {
    const snapshot = { ...adventure, openingScene: "", messages: [], activeState: { ...adventure.activeState, turn: 1 } };
    const start = performance.now();
    service.setAdventure(snapshot.id, snapshot.storyCards);
    service.setMode("shadow");
    await waitFor(() => service.getState().loaded || service.getState().indexError);
    if (service.getState().indexError) throw new Error(service.getState().indexError);
    const readyMs = performance.now() - start;
    await waitFor(() => !service.getState().progress.pending || service.getState().indexError);
    if (service.getState().indexError) throw new Error(service.getState().indexError);
    const indexedMs = performance.now() - start;
    const queries = [];
    const examples = snapshot.storyCards.filter(card => card.active && card.inclusionPolicy !== "manual" && card.content.length > 100 && card.type !== "relationship").slice(0, 8);
    const excerpts = examples.map(card => [card.title,
      card.content.replaceAll(card.title, "").split(/(?<=[.!?])\s+/).find(line => line.length >= 45 && line.length <= 250) ?? card.content.slice(0, 175)]);
    for (const [expected, text] of [...paraphrases, ...excerpts]) {
      const card = snapshot.storyCards.find(candidate => candidate.title === expected);
      const turn = { ...snapshot, messages: [{ id: "bench-input", role: "user", content: text, createdAt: snapshot.createdAt }] };
      const baseline = buildContext(turn, { currentInput: text });
      service.configure({ minSimilarity: 0.50 });
      const result = await service.resolve(turn, text);
      if (!result) throw new Error("Warm retrieval was skipped.");
      const shadow = buildContext(turn, { currentInput: text, semanticRetrieval: result });
      if (JSON.stringify(shadow.messages) !== JSON.stringify(baseline.messages)) throw new Error("Shadow changed the provider payload.");
      const merged = buildContext(turn, { currentInput: text, semanticRetrieval: { ...result, mode: "enabled" } });
      const calibration = {};
      for (const threshold of [0.45, 0.50, 0.55]) {
        service.configure({ minSimilarity: threshold });
        const trial = threshold === 0.50 ? result : await service.resolve(turn, text);
        calibration[threshold] = { hit: trial.candidates.some(candidate => candidate.storyCardId === card.id), count: trial.candidates.length };
      }
      queries.push({
        expected,
        kind: paraphrases.some(([title, line]) => title === expected && line === text) ? "paraphrase" : "excerpt",
        baselineHit: baseline.sections.some(section => section.id === "storyCards" && section.items.some(item => item.id === card.id)),
        calibration,
        returned: merged.semanticDecisions.map(decision => [decision.title, Number(decision.score.toFixed(3))]),
        matchedExpected: result.candidates.some(candidate => candidate.storyCardId === card.id),
        ms: Math.round(result.durationMs * 10) / 10,
        tokenDelta: merged.totalEstimatedTokens - baseline.totalEstimatedTokens,
        commonPrefixCharacters: compareLocalContexts(baseline, merged).commonPrefixCharacters,
        baselinePayloadCharacters: JSON.stringify(baseline.messages).length,
        error: result.error,
      });
    }
    fixtures.push({ title: adventure.title, readyMs, indexedMs, indexed: service.getState().progress.indexed, queries });
  }
  clearInterval(timer);
  const { vectorBytes, modelBytes } = service.getState();
  await service.offloadDevice();
  const offload = service.getState();
  if (offload.loaded || offload.modelBytes || offload.vectorBytes !== vectorBytes || offload.settings.mode !== "disabled") throw new Error("Device offload did not preserve the vector index.");
  await service.uninstall();
  const uninstalled = service.getState();
  if (uninstalled.loaded || uninstalled.modelBytes || uninstalled.vectorBytes || uninstalled.installation !== "absent") throw new Error("Uninstall left feature resources behind.");
  window.vectorBenchmark = { installMs, vectorBytes, modelBytes, maxMainThreadDelay, fixtures };
} catch (error) {
  window.vectorBenchmark = { error: error.stack || String(error) };
} finally {
  service.dispose();
}
`;

const profile = await mkdtemp(join(tmpdir(), "aist-vector-benchmark-"));
const server = await createServer({
  server: { host: "127.0.0.1", port: 0 },
  plugins: [{
    name: "local-vector-benchmark",
    configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        const pathname = request.url?.split("?")[0];
        const asset = pathname?.startsWith("/AI-Story-Teller-Pages/__vector-bench-asset/") && pathname.split("/").at(-1);
        if (assetDirectory && asset && assetNames.has(asset)) {
          const bytes = await readFile(join(assetDirectory, asset)).catch(() => undefined);
          response.statusCode = bytes ? 200 : 404;
          response.end(bytes);
          return;
        }
        if (pathname !== "/AI-Story-Teller-Pages/__vector-benchmark") return next();
        response.setHeader("Content-Type", "text/html");
        response.end(await vite.transformIndexHtml(request.url, '<!doctype html><meta charset="utf-8"><script type="module">' + browserScript + "</script>"));
      });
    },
  }],
});
let child;
let socket;
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
try {
  await server.listen();
  const url = server.resolvedUrls.local[0] + "__vector-benchmark" + (assetDirectory ? "?localAssets" : "");
  child = spawn(chrome, [
    "--headless=new", "--no-first-run", "--no-default-browser-check", "--remote-debugging-port=0",
    "--user-data-dir=" + profile, "about:blank",
  ], { windowsHide: true, stdio: "ignore" });
  let port;
  for (let attempt = 0; attempt < 100 && !port; attempt++) {
    try { port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); }
    catch { await delay(100); }
  }
  if (!port) throw new Error("Chrome did not open its debugging port.");
  const targets = await fetch("http://127.0.0.1:" + port + "/json/list").then(response => response.json());
  socket = new WebSocket(targets.find(target => target.type === "page").webSocketDebuggerUrl);
  const requests = new Map();
  let id = 0;
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const requestUrls = new Map();
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      requests.get(message.id)?.(message.result);
      requests.delete(message.id);
    }
    if (message.method === "Network.requestWillBeSent") {
      const { requestId, request } = message.params;
      const assetUrl = new URL(request.url);
      if (assetUrl.origin !== new URL(url).origin) requestUrls.set(requestId, assetUrl.origin + assetUrl.pathname);
    }
    if (message.method === "Network.loadingFailed" && requestUrls.has(message.params.requestId)) {
      console.error(message.params.errorText, requestUrls.get(message.params.requestId));
    }
    if (message.method === "Runtime.exceptionThrown") {
      console.error(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    }
  });
  function call(method, params) {
    return new Promise(resolve => {
      requests.set(++id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  await call("Runtime.enable");
  await call("Network.enable");
  await call("Page.navigate", { url });
  let result;
  for (let attempt = 0; attempt < 480 && !result; attempt++) {
    await delay(500);
    result = (await call("Runtime.evaluate", { expression: "window.vectorBenchmark", returnByValue: true }))?.result?.value;
  }
  if (!result || result.error) throw new Error(result?.error ?? "The browser did not return benchmark results.");
  if (process.argv.includes("--summary")) {
    const queries = result.fixtures.flatMap(fixture => fixture.queries);
    const latencies = queries.map(query => query.ms).sort((a, b) => a - b);
    const deltas = queries.map(query => query.tokenDelta);
    console.log(JSON.stringify({
      ...result,
      transport: assetDirectory ? "checksum-verified loopback assets" : "public asset hosts",
      fixtures: result.fixtures.map(({ title, readyMs, indexedMs, indexed }) => ({ title, readyMs, indexedMs, indexed })),
      calibration: Object.fromEntries([0.45, 0.50, 0.55].map(threshold => [threshold, {
        hits: queries.filter(query => query.calibration[threshold].hit).length,
        paraphraseHits: queries.filter(query => query.kind === "paraphrase" && query.calibration[threshold].hit).length,
        candidates: queries.reduce((total, query) => total + query.calibration[threshold].count, 0),
      }])),
      queries: queries.length,
      keywordBaselineHits: queries.filter(query => query.baselineHit).length,
      latencyMs: { min: latencies[0], median: latencies[Math.floor(latencies.length / 2)], p95: latencies[Math.ceil(latencies.length * 0.95) - 1], max: latencies.at(-1) },
      contextTokenDelta: { min: Math.min(...deltas), mean: deltas.reduce((sum, delta) => sum + delta, 0) / deltas.length, max: Math.max(...deltas) },
      changedPayloads: queries.filter(query => query.commonPrefixCharacters < query.baselinePayloadCharacters).length,
      timeouts: queries.filter(query => query.error).length,
    }, null, 2));
  } else console.log(JSON.stringify(result, null, 2));
} finally {
  socket?.close();
  child?.kill();
  await server.close();
  // Chrome may release its profile directory asynchronously after process exit.
  if (resolve(dirname(profile)) === resolve(tmpdir()) && basename(profile).startsWith("aist-vector-benchmark-")) {
    await rm(profile, { recursive: true, force: true, maxRetries: 10 }).catch(() => undefined);
  }
}
