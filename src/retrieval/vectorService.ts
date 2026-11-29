import type { Adventure, InputMode } from "../types/adventure";
import { extractInlineThoughts } from "../contextBuilder/contextBuilder";
import { boundedSuffix } from "./embeddingModel";
import { deleteModelCache, downloadModel, modelStorage } from "./modelCache";
import { indexSnapshot } from "./vectorIndex";
import { readSettings, saveSettings, validateSettings } from "./vectorSettings";
import { clearVectors, deleteVectors, vectorStorage } from "./vectorStore";
import { VECTOR_STORAGE_LOCK } from "./vectorTypes";
import type { IndexProgress, IndexSnapshot, ModelState, RetrievalDiagnostics, VectorSettings, WorkerRequest, WorkerResponse } from "./vectorTypes";

export type ResolveVectorCandidates = (adventure: Adventure, input?: string, mode?: InputMode) =>
  Promise<RetrievalDiagnostics | undefined> | undefined;

interface VectorState {
  settings: VectorSettings;
  installation: ModelState;
  loaded: boolean;
  modelBytes: number;
  vectorBytes: number;
  progress: IndexProgress;
  hasActiveAdventure: boolean;
  download?: { complete: number; total: number };
  lastRetrieval?: RetrievalDiagnostics;
  indexError?: string;
  error?: string;
  managing: boolean;
}

function storyText(text: string): string {
  return text.replace(/\[\s*(?:ai\s*-|out of character\s*:)[^\]]*\]|\bai[ \t]*-.*$/gim, "").trim();
}

export function prepareQuery(adventure: Pick<Adventure, "messages" | "openingScene">, input: string | undefined, count: number) {
  const current = storyText(input ?? "");
  if (input?.trim() && !current) return "";
  const messages = adventure.messages;
  const history: string[] = [];
  for (let i = messages.length - 1; i >= 0 && history.length < count; i--) {
    const message = messages[i];
    if (message.inputMode === "comms" || (message.role !== "user" && message.role !== "assistant")) continue;
    if (i === messages.length - 1 && message.role === "user" && input === message.content) continue;
    const text = storyText(message.role === "assistant" ? extractInlineThoughts(message.content).cleanContent : message.content);
    if (text) history.push(boundedSuffix(text, Math.floor((current ? 235 : 475) / count)));
  }
  if (!history.length && adventure.openingScene) history.push(boundedSuffix(storyText(adventure.openingScene), 235));
  return [boundedSuffix(current, 235), ...history].filter(Boolean).join("\n");
}

interface PendingQuery {
  timer: ReturnType<typeof setTimeout>;
  finish: (candidates: RetrievalDiagnostics["candidates"], error?: string) => void;
}

export class VectorService {
  private state: VectorState = {
    settings: readSettings(), installation: "absent", loaded: false, managing: false,
    modelBytes: 0, vectorBytes: 0, progress: { indexed: 0, pending: 0 }, hasActiveAdventure: false,
  };
  private readonly listeners = new Set<() => void>();
  private worker?: Worker;
  private snapshot?: IndexSnapshot;
  private cardSource?: Adventure["storyCards"];
  private visible = true;
  private pausedIndex = false;
  private indexOnly = false;
  private alive = false;
  private sequence = 0;
  private manager?: AbortController;
  private management?: Promise<void>;
  private channel?: BroadcastChannel;
  private peerVersion = 0;
  private peerManaging = false;
  private readonly pending = new Map<number, PendingQuery>();

  constructor(private readonly createWorker = () => new Worker(new URL("./vector.worker.ts", import.meta.url), { type: "module" })) {}

  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(patch: Partial<VectorState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }

  mount() {
    this.alive = true;
    if (typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel(VECTOR_STORAGE_LOCK);
      this.channel.onmessage = ({ data }: MessageEvent<"start" | "clear" | "end">) => {
        if (data === "start" || data === "clear") {
          this.peerManaging = true;
          this.indexOnly = false;
          if (data === "clear") this.pausedIndex = true;
          this.release();
          if (globalThis.navigator?.locks) void this.resumeAfterPeer();
        } else if (data === "end" && !globalThis.navigator?.locks) {
          void this.resumeAfterPeer();
        }
      };
    }
    void this.refreshStorage().then(() => this.syncWorker());
  }

  dispose() {
    this.alive = false;
    this.manager?.abort();
    this.channel?.close();
    this.channel = undefined;
    this.peerVersion++;
    this.peerManaging = false;
    this.release();
  }

  private async resumeAfterPeer() {
    const version = ++this.peerVersion;
    const locks = globalThis.navigator?.locks;
    if (locks) await locks.request(VECTOR_STORAGE_LOCK, { mode: "shared" }, () => undefined);
    if (!this.alive || version !== this.peerVersion) return;
    await this.refreshStorage();
    this.peerManaging = false;
    this.syncWorker();
  }

  private async refreshStorage() {
    try {
      const model = await modelStorage();
      if (!this.alive) return;
      this.update({ modelBytes: model.bytes, installation: model.installed ? "installed" : "absent" });
      if (!model.installed) this.setMode("disabled");
      this.update({ vectorBytes: await vectorStorage() });
    } catch (error) {
      if (this.alive) this.update({ error: String(error) });
    }
  }

  setAdventure(adventureId?: string, storyCards?: Adventure["storyCards"]) {
    const next = adventureId && storyCards ? indexSnapshot({ id: adventureId, storyCards }) : undefined;
    this.cardSource = storyCards;
    if (JSON.stringify(next) === JSON.stringify(this.snapshot)) return;
    this.cancelQueries("The Story Card snapshot changed.");
    this.snapshot = next;
    if (!next) this.release();
    this.pausedIndex = false;
    this.update({ progress: { indexed: 0, pending: next?.cards.length ?? 0 }, hasActiveAdventure: Boolean(next), indexError: undefined });
    this.syncWorker();
  }

  setVisible(visible: boolean) {
    this.visible = visible;
    if (!visible) this.cancelQueries("Page became inactive.");
    this.syncWorker();
  }

  configure = (patch: Partial<Omit<VectorSettings, "mode">>) => {
    const settings = validateSettings({ ...this.state.settings, ...patch });
    saveSettings(settings);
    this.update({ settings });
  };

  setMode = (mode: VectorSettings["mode"]) => {
    if (mode !== "disabled" && (this.state.installation !== "installed" || this.state.managing)) return;
    if (mode !== this.state.settings.mode) {
      this.cancelQueries("Retrieval mode changed.");
      const settings = { ...this.state.settings, mode };
      saveSettings(settings);
      this.update({ settings });
    }
    if (mode === "disabled") {
      this.indexOnly = false;
      this.release();
    }
    else {
      this.pausedIndex = false;
      this.syncWorker();
    }
  };

  private post(message: WorkerRequest) {
    this.worker?.postMessage(message);
  }

  private getWorker() {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    this.worker = worker;
    worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      if (worker !== this.worker) return;
      switch (data.type) {
        case "loaded": this.update({ loaded: true }); break;
        case "progress":
          if (data.adventureId !== this.snapshot?.adventureId) break;
          if (data.progress.indexed !== this.state.progress.indexed || data.progress.pending !== this.state.progress.pending) {
            this.update({ progress: data.progress });
          }
          if (!data.progress.pending && this.indexOnly && this.state.settings.mode === "disabled") {
            this.indexOnly = false;
            this.release();
            void this.refreshStorage();
            break;
          }
          if (!data.progress.pending) void vectorStorage().then(bytes => {
            if (worker === this.worker) this.update({ vectorBytes: bytes });
          }, () => undefined);
          break;
        case "indexError": this.update({ indexError: data.error }); break;
        case "query": this.pending.get(data.id)?.finish(data.candidates, data.error); break;
      }
    };
    worker.onerror = (event) => {
      if (worker !== this.worker) return;
      this.update({ indexError: event.message || "Local inference worker failed." });
      this.release(event.message || "Local inference worker failed.");
    };
    return worker;
  }

  private syncWorker() {
    if (!this.alive || this.peerManaging || this.state.managing || this.state.installation !== "installed"
      || (this.state.settings.mode === "disabled" && !this.indexOnly)) return;
    if (this.visible && this.snapshot && !this.pausedIndex) {
      try { this.getWorker(); }
      catch (error) { this.update({ indexError: String(error) }); return; }
    }
    this.post({ type: "snapshot", snapshot: this.snapshot, visible: this.visible, index: !this.pausedIndex });
  }

  private cancelQueries(reason: string) {
    for (const [id, query] of this.pending) {
      this.post({ type: "cancel", id });
      query.finish([], reason);
    }
  }

  private release(reason = "Local inference worker released.") {
    this.cancelQueries(reason);
    this.worker?.terminate();
    this.worker = undefined;
    if (this.state.loaded) this.update({ loaded: false });
  }

  resolve: ResolveVectorCandidates = (adventure, input, mode) => {
    const settings = this.state.settings;
    const retrievalMode = settings.mode;
    const activeSnapshot = this.snapshot;
    if (retrievalMode === "disabled" || mode === "comms" || this.state.installation !== "installed"
      || !this.alive || !this.visible || this.peerManaging || this.state.managing || activeSnapshot?.adventureId !== adventure.id) return;
    const start = performance.now();
    const queryText = prepareQuery(adventure, input, settings.historyMessages);
    if (!queryText) return;
    const snapshot = adventure.storyCards === this.cardSource ? undefined : indexSnapshot(adventure);
    const id = ++this.sequence;
    return new Promise<RetrievalDiagnostics>(resolve => {
      const finish: PendingQuery["finish"] = (candidates, error) => {
        const query = this.pending.get(id);
        if (!query) return;
        clearTimeout(query.timer);
        this.pending.delete(id);
        const durationMs = performance.now() - start;
        const diagnostics = durationMs > settings.waitMs && !error
          ? { mode: retrievalMode, durationMs, candidates: [], error: "Local retrieval timed out." }
          : { mode: retrievalMode, durationMs, candidates, error };
        this.update({ lastRetrieval: diagnostics });
        resolve(diagnostics);
      };
      const timer = setTimeout(() => {
        this.post({ type: "cancel", id });
        finish([], "Local retrieval timed out.");
      }, Math.max(0, settings.waitMs - (performance.now() - start)));
      this.pending.set(id, { timer, finish });
      try {
        if (!this.worker) {
          this.getWorker();
          this.syncWorker();
        }
        this.post({ type: "query", id, adventureId: adventure.id, snapshot, text: queryText, settings });
      } catch (error) {
        finish([], String(error));
      }
    });
  };

  offloadMemory = () => {
    this.indexOnly = false;
    this.release();
  };

  private manage(operation: (signal: AbortSignal) => Promise<void>, restart: boolean, action?: "clear", cancel = false): Promise<void> {
    if (this.management) {
      if (!cancel) return this.management;
      this.manager?.abort();
      return this.management.then(() => this.manage(operation, restart, action, cancel));
    }
    this.management = this.runManagement(operation, restart, action).finally(() => { this.management = undefined; });
    return this.management;
  }

  private async runManagement(operation: (signal: AbortSignal) => Promise<void>, restart: boolean, action?: "clear") {
    const controller = new AbortController();
    this.manager = controller;
    this.update({ managing: true, error: undefined });
    this.release();
    this.channel?.postMessage(action ?? "start");
    try {
      const run = () => operation(controller.signal);
      const locks = globalThis.navigator?.locks;
      if (locks) await locks.request(VECTOR_STORAGE_LOCK, { signal: controller.signal }, run);
      else await run();
    } catch (error) {
      if (this.alive && !controller.signal.aborted) this.update({ error: String(error) });
    } finally {
      await this.refreshStorage();
      this.manager = undefined;
      this.update({ managing: false, download: undefined });
      this.channel?.postMessage("end");
      if (restart && !controller.signal.aborted) this.syncWorker();
    }
  }

  install = () => this.manage(async signal => {
    this.update({ installation: "installing" });
    await downloadModel(signal, (complete, total) => this.update({ download: { complete, total } }));
    this.indexOnly = this.state.settings.mode === "disabled";
    this.pausedIndex = false;
  }, true);

  offloadDevice = () => {
    this.setMode("disabled");
    return this.manage(() => deleteModelCache(), false, undefined, true);
  };

  resetIndex = (rebuild: boolean) => this.manage(async () => {
    this.pausedIndex = !rebuild;
    this.indexOnly = rebuild && this.state.settings.mode === "disabled";
    await clearVectors();
    this.update({ progress: { indexed: 0, pending: this.snapshot?.cards.length ?? 0 }, indexError: undefined });
  }, rebuild, rebuild ? undefined : "clear", true);

  uninstall = () => {
    this.setMode("disabled");
    return this.manage(async () => {
      await Promise.all([deleteModelCache(), deleteVectors()]);
      this.update({ progress: { indexed: 0, pending: this.snapshot?.cards.length ?? 0 }, indexError: undefined });
    }, false, undefined, true);
  };
}
