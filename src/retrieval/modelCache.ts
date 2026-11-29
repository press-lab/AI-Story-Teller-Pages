import { ASSET_ROOT, MODEL_FILES, RUNTIME_FILES, RUNTIME_ROOT } from "./embeddingModel";

const CACHE_NAME = "aist-semantic-model-v1";
const assets: Array<{ name: string; bytes: number; url: string; gitBlob?: string; sha256?: string }> = [
  ...MODEL_FILES.map(file => ({ ...file, url: ASSET_ROOT + file.name })),
  ...RUNTIME_FILES.map(file => ({ ...file, url: RUNTIME_ROOT + file.name })),
];

function verifiedHeader(response: Response | undefined, bytes: number) {
  return response?.headers.get("x-aist-bytes") === String(bytes);
}

async function verify(blob: Blob, asset: typeof assets[number]) {
  if (blob.size !== asset.bytes) throw new Error("Unexpected asset size for " + asset.name + ".");
  const header = new TextEncoder().encode("blob " + blob.size + "\0");
  const bytes = asset.gitBlob ? new Blob([header, blob]) : blob;
  const digest = new Uint8Array(await crypto.subtle.digest(asset.gitBlob ? "SHA-1" : "SHA-256", await bytes.arrayBuffer()));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
  if (hex !== (asset.gitBlob ?? asset.sha256)) throw new Error("Asset verification failed for " + asset.name + ".");
}

export async function modelStorage(): Promise<{ installed: boolean; bytes: number }> {
  if (!await caches.has(CACHE_NAME)) return { installed: false, bytes: 0 };
  const cache = await caches.open(CACHE_NAME);
  const inspected = await Promise.all(assets.map(async asset => verifiedHeader(await cache.match(asset.url), asset.bytes)));
  return {
    installed: inspected.every(Boolean),
    bytes: assets.reduce((total, asset, index) => total + (inspected[index] ? asset.bytes : 0), 0),
  };
}

export async function openInstalledModel(): Promise<Cache> {
  if (!(await modelStorage()).installed) throw new Error("Install the local model in Settings.");
  return caches.open(CACHE_NAME);
}

export async function downloadModel(signal: AbortSignal, onProgress: (complete: number, total: number) => void) {
  const cache = await caches.open(CACHE_NAME);
  for (const [index, asset] of assets.entries()) {
    signal.throwIfAborted();
    if (!verifiedHeader(await cache.match(asset.url), asset.bytes)) {
      const response = await fetch(asset.url, { signal, cache: "no-store", credentials: "omit" }).catch(error => {
        throw new Error("Could not download " + asset.name + ".", { cause: error });
      });
      if (!response.ok) throw new Error("Model asset download failed (" + response.status + ").");
      const blob = await response.blob();
      await verify(blob, asset);
      signal.throwIfAborted();
      await cache.put(asset.url, new Response(blob, { headers: { "x-aist-bytes": String(blob.size) } }));
    }
    onProgress(index + 1, assets.length);
  }
}

export async function deleteModelCache(): Promise<void> {
  await caches.delete(CACHE_NAME);
}
