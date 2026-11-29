import type { StoryCardVector } from "./vectorTypes";
import { EMBEDDING_DIMENSIONS, MODEL_ID, MODEL_REVISION } from "./embeddingModel";

const DATABASE = "aist-semantic-vectors";
const STORE = "chunks";

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

async function openStore(create: boolean) {
  const operation = indexedDB.open(DATABASE, 1);
  let absent = false;
  operation.onupgradeneeded = () => {
    if (!create) {
      absent = true;
      operation.transaction?.abort();
      return;
    }
    operation.result.createObjectStore(STORE, { keyPath: ["adventureId", "storyCardId", "chunkIndex"] })
      .createIndex("adventure", "adventureId");
  };
  try {
    const database = await request(operation);
    database.onversionchange = () => database.close();
    return database;
  } catch (error) {
    if (absent) return undefined;
    throw error;
  }
}

async function transaction<T>(
  mode: IDBTransactionMode, run: (store: IDBObjectStore) => T | Promise<T>, whenAbsent?: { value: T },
): Promise<T> {
  const database = await openStore(!whenAbsent);
  if (!database && whenAbsent) return whenAbsent.value;
  if (!database) throw new Error("Could not open the vector index.");
  try {
    const tx = database.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error("Vector transaction aborted."));
    });
    const [value] = await Promise.all([run(tx.objectStore(STORE)), done]);
    return value;
  } finally {
    database.close();
  }
}

export function vectorsForAdventure(adventureId: string): Promise<StoryCardVector[]> {
  return transaction("readonly", store => request<StoryCardVector[]>(store.index("adventure").getAll(adventureId)), { value: [] });
}

export function currentVector(vector: StoryCardVector, hashes: ReadonlyMap<string, string>): boolean {
  return vector.modelId === MODEL_ID && vector.modelRevision === MODEL_REVISION
    && hashes.get(vector.storyCardId) === vector.contentHash
    && vector.embedding instanceof Float32Array && vector.embedding.length === EMBEDDING_DIMENSIONS;
}

export async function saveVector(vector: StoryCardVector): Promise<void> {
  await transaction("readwrite", store => request(store.put(vector)));
}

export async function removeVectors(records: readonly StoryCardVector[]): Promise<void> {
  if (records.length) await transaction("readwrite", store => Promise.all(records.map(async record => {
    const key = [record.adventureId, record.storyCardId, record.chunkIndex];
    const latest = await request<StoryCardVector | undefined>(store.get(key));
    if (latest?.contentHash === record.contentHash && latest.modelRevision === record.modelRevision && latest.modelId === record.modelId) {
      await request(store.delete(key));
    }
  })), { value: [] });
}

export function vectorStorage(): Promise<number> {
  return transaction("readonly", store => new Promise<number>((resolve, reject) => {
    const cursor = store.openCursor();
    let bytes = 0;
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) { resolve(bytes); return; }
      const record = row.value as StoryCardVector;
      const { embedding, ...metadata } = record;
      bytes += embedding.byteLength + JSON.stringify(metadata).length * 2;
      row.continue();
    };
  }), { value: 0 });
}

export async function clearVectors(): Promise<void> {
  await transaction("readwrite", store => request(store.clear()), { value: undefined });
}

export async function deleteVectors(): Promise<void> {
  await request(indexedDB.deleteDatabase(DATABASE));
}
