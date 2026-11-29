import { loadEmbeddingModel } from "./embeddingModel";
import { openInstalledModel } from "./modelCache";
import { currentRecords, reconcileIndex } from "./vectorIndex";
import { searchVectors } from "./vectorSearch";
import { VECTOR_STORAGE_LOCK } from "./vectorTypes";
import type { IndexSnapshot, WorkerRequest, WorkerResponse } from "./vectorTypes";

type Query = Extract<WorkerRequest, { type: "query" }> & { snapshot: IndexSnapshot };
const queries = new Map<number, Query>();
let activeQuery: number | undefined;
let canceled = false;
let snapshot: IndexSnapshot | undefined;
let visible = false;
let revision = 0;
let index: ReturnType<typeof reconcileIndex> | undefined;
let busy = false;
let model: Awaited<ReturnType<typeof loadEmbeddingModel>> | undefined;

function send(message: WorkerResponse) { self.postMessage(message); }
function errorText(error: unknown) { return error instanceof Error ? error.message : String(error); }

async function embed(text: string) {
  if (!model) {
    model = await loadEmbeddingModel(await openInstalledModel());
    send({ type: "loaded" });
  }
  return model.embed(text);
}

async function step(): Promise<void> {
  if (busy || !visible) return;
  const query = queries.values().next().value;
  const indexing = index;
  const indexingAdventure = snapshot?.adventureId;
  if (!query && !indexing) return;
  busy = true;
  try {
    if (query) {
      queries.delete(query.id);
      activeQuery = query.id;
      canceled = false;
      try {
        const { valid } = await currentRecords(query.snapshot);
        const candidates = valid.length && !canceled
          ? searchVectors(await embed(query.text), valid, query.settings.minSimilarity, query.settings.maxCandidates) : [];
        if (!canceled) send({ type: "query", id: query.id, candidates });
      } catch (error) {
        if (!canceled) send({ type: "query", id: query.id, candidates: [], error: errorText(error) });
      } finally {
        activeQuery = undefined;
      }
    } else if (indexing && indexingAdventure) {
      try {
        const progress = navigator.locks
          ? await navigator.locks.request(VECTOR_STORAGE_LOCK, { mode: "shared" }, () => indexing.next())
          : await indexing.next();
        if (index === indexing) {
          if (progress.done) index = undefined;
          else send({ type: "progress", adventureId: indexingAdventure, progress: progress.value });
        }
      } catch (error) {
        if (index === indexing) {
          index = undefined;
          send({ type: "indexError", error: errorText(error) });
        }
      }
    }
  } finally {
    busy = false;
    // Yield to incoming query, visibility, and cancellation messages between chunks.
    setTimeout(() => void step(), 0);
  }
}

self.addEventListener("message", ({ data }: MessageEvent<WorkerRequest>) => {
  switch (data.type) {
    case "snapshot": {
      visible = data.visible;
      snapshot = data.snapshot;
      const epoch = ++revision;
      index = snapshot && visible && data.index ? reconcileIndex(snapshot, embed, () => epoch === revision && visible) : undefined;
      break;
    }
    case "query": {
      const querySnapshot = data.snapshot ?? snapshot;
      if (querySnapshot?.adventureId === data.adventureId) queries.set(data.id, { ...data, snapshot: querySnapshot });
      else send({ type: "query", id: data.id, candidates: [], error: "The active adventure changed." });
      break;
    }
    case "cancel":
      queries.delete(data.id);
      if (activeQuery === data.id) canceled = true;
      break;
  }
  void step();
});
