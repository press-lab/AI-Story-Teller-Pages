import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDefaultAdventure, makeStoryCard } from "../state/defaults";
import { modelStorage, deleteModelCache, downloadModel } from "./modelCache";
import { deleteVectors, vectorStorage } from "./vectorStore";
import { prepareQuery, VectorService } from "./vectorService";
import type { WorkerRequest, WorkerResponse } from "./vectorTypes";

vi.mock("./modelCache", () => ({ modelStorage: vi.fn(), deleteModelCache: vi.fn(), downloadModel: vi.fn() }));
vi.mock("./vectorStore", () => ({ vectorStorage: vi.fn(), deleteVectors: vi.fn(), clearVectors: vi.fn() }));

class MockWorker {
  onmessage?: (event: { data: WorkerResponse }) => void;
  onerror?: (event: { message: string }) => void;
  postMessage = vi.fn<(message: WorkerRequest) => void>();
  terminate = vi.fn();
}

beforeEach(() => vi.stubGlobal("navigator", undefined));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

async function setup() {
  vi.mocked(modelStorage).mockResolvedValue({ installed: true, bytes: 45 });
  vi.mocked(vectorStorage).mockResolvedValue(20);
  const workers: MockWorker[] = [];
  const service = new VectorService(() => {
    const worker = new MockWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  const adventure = createDefaultAdventure();
  adventure.storyCards = [makeStoryCard({ title: "Hidden tower", content: "A grey tower hides a nocturnal assembly." })];
  service.mount();
  service.setAdventure(adventure.id, adventure.storyCards);
  await vi.waitFor(() => expect(service.getState().installation).toBe("installed"));
  return { service, workers, adventure };
}

it("is inert while disabled and rejects timed-out, failed, and previous-adventure responses", async () => {
  const { service, workers, adventure } = await setup();
  try {
    expect(service.resolve(adventure, "tower")).toBeUndefined();
    expect(workers).toHaveLength(0);
    expect(downloadModel).not.toHaveBeenCalled();
    service.setMode("enabled");
    service.configure({ waitMs: 25 });
    const worker = workers[0];
    const timed = await service.resolve(adventure, "tower");
    expect(timed).toMatchObject({ candidates: [], error: "Local retrieval timed out." });
    const expired = worker.postMessage.mock.calls.map(([request]) => request).find(request => request.type === "query")!;
    worker.onmessage?.({ data: { type: "query", id: expired.id, candidates: [{ storyCardId: "late", score: 1 }] } });
    expect(service.getState().lastRetrieval).toBe(timed);
    const failed = service.resolve(adventure, "tower");
    worker.onerror?.({ message: "WASM failed" });
    expect(await failed).toMatchObject({ candidates: [], error: "WASM failed" });
    expect(worker.terminate).toHaveBeenCalledOnce();
    const pending = service.resolve(adventure, "tower");
    service.setAdventure("different", adventure.storyCards);
    expect(await pending).toMatchObject({ candidates: [], error: "The Story Card snapshot changed." });
    expect(service.resolve(adventure, "tower")).toBeUndefined();
  } finally { service.dispose(); }
});

it("releases inference, retains vectors on device offload, and removes feature data on uninstall", async () => {
  const { service, workers } = await setup();
  try {
    service.setMode("shadow");
    workers[0].onmessage?.({ data: { type: "loaded" } });
    expect(service.getState().loaded).toBe(true);
    service.offloadMemory();
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(service.getState()).toMatchObject({ loaded: false, modelBytes: 45, vectorBytes: 20 });
    vi.mocked(modelStorage).mockResolvedValue({ installed: false, bytes: 0 });
    await service.offloadDevice();
    expect(deleteModelCache).toHaveBeenCalledOnce();
    expect(deleteVectors).not.toHaveBeenCalled();
    expect(service.getState()).toMatchObject({ installation: "absent", vectorBytes: 20, settings: { mode: "disabled" } });
    vi.mocked(vectorStorage).mockResolvedValue(0);
    await service.uninstall();
    expect(deleteVectors).toHaveBeenCalledOnce();
    expect(service.getState()).toMatchObject({ modelBytes: 0, vectorBytes: 0 });
  } finally { service.dispose(); }
});

it("cancels a pending install before uninstall can remove its data", async () => {
  const { service } = await setup();
  let entered = false;
  vi.mocked(downloadModel).mockImplementation(signal => new Promise((_, reject) => {
    entered = true;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
  const install = service.install();
  try {
    await vi.waitFor(() => expect(entered).toBe(true));
    vi.mocked(modelStorage).mockResolvedValue({ installed: false, bytes: 0 });
    vi.mocked(vectorStorage).mockResolvedValue(0);
    await service.uninstall();
    await install;
    expect(deleteModelCache).toHaveBeenCalledOnce();
    expect(deleteVectors).toHaveBeenCalledOnce();
    expect(service.getState()).toMatchObject({ installation: "absent", managing: false, vectorBytes: 0 });
  } finally { service.dispose(); }
});

it("uses bounded story text and skips author communication and repeated submitted text", () => {
  const adventure = createDefaultAdventure();
  adventure.messages = [
    { id: "1", role: "assistant", content: "The bell rings.", createdAt: "" },
    { id: "2", role: "user", content: "Private direction", inputMode: "comms", createdAt: "" },
    { id: "3", role: "user", content: "I wait. [AI - Do not use this.]", createdAt: "" },
  ];
  expect(prepareQuery(adventure, adventure.messages[2].content, 4)).toBe("I wait.\nThe bell rings.");
  expect(prepareQuery(adventure, "🪄".repeat(2000), 4)).not.toContain("�");
});
