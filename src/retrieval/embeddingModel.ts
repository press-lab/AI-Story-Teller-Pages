export const MODEL_ID = "Xenova/all-MiniLM-L6-v2";
export const MODEL_REVISION = "751bff37182d3f1213fa05d7196b954e230abad9";
export const EMBEDDING_DIMENSIONS = 384;
export const ASSET_ROOT = "https://huggingface.co/" + MODEL_ID + "/resolve/" + MODEL_REVISION + "/";
export const RUNTIME_ROOT = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/";
export const MODEL_FILES = [
  { name: "config.json", bytes: 650, gitBlob: "72147e4ff4426ebedbfa2146c4a0999def51a313" },
  { name: "tokenizer.json", bytes: 711661, gitBlob: "c17ed520ed8438736732a54957a69306b8822215" },
  { name: "tokenizer_config.json", bytes: 366, gitBlob: "37fca74771bc76a8e01178ce3a6055a0995f8093" },
  { name: "onnx/model_quantized.onnx", bytes: 22972370, sha256: "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1" },
];
export const RUNTIME_FILES = [
  { name: "ort-wasm-simd-threaded.jsep.mjs", bytes: 44484, sha256: "08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9" },
  { name: "ort-wasm-simd-threaded.jsep.wasm", bytes: 21596019, sha256: "c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39" },
];

const MAX_BYTES = 480;
const encoder = new TextEncoder();

/** A byte bound also caps the number of WordPiece tokens below BERT's 512 positions. */
export function chunkStoryCard(heading: string, content: string): string[] {
  const chunks: string[] = [];
  const prefix = boundedSuffix(heading, 119, false).trimEnd() + "\n";
  let chunk = prefix;
  let bytes = encoder.encode(prefix).length;
  for (const part of content.match(/\S+\s*|\s+/gu) ?? []) {
    if (bytes + encoder.encode(part).length > MAX_BYTES && chunk !== prefix) {
      chunks.push(chunk.trim());
      chunk = prefix;
      bytes = encoder.encode(prefix).length;
    }
    for (const character of part) {
      const length = encoder.encode(character).length;
      if (length + bytes > MAX_BYTES) {
        chunks.push(chunk.trim());
        chunk = prefix;
        bytes = encoder.encode(prefix).length;
      }
      chunk += character;
      bytes += length;
    }
  }
  if (chunk.trim()) chunks.push(chunk.trim());
  return chunks;
}

export function boundedSuffix(text: string, limit = MAX_BYTES, fromEnd = true): string {
  const bytes = encoder.encode(text);
  if (bytes.length <= limit) return text;
  let start = fromEnd ? bytes.length - limit : 0;
  let end = fromEnd ? bytes.length : limit;
  while ((bytes[start] & 0xc0) === 0x80) start++;
  while ((bytes[end] & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.subarray(start, end));
}

export async function loadEmbeddingModel(cache: Cache) {
  const { env, pipeline } = await import("@huggingface/transformers");
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.useBrowserCache = false;
  env.useCustomCache = true;
  env.customCache = {
    match: async (key: string) => {
      const file = MODEL_FILES.find(asset => key.endsWith("/" + asset.name));
      return file ? await cache.match(ASSET_ROOT + file.name) : undefined;
    },
    put: async () => { throw new Error("Model assets must be installed from Settings."); },
  };
  const wasm = env.backends.onnx.wasm!;
  wasm.numThreads = 1;
  wasm.proxy = false;
  const [moduleResponse, wasmResponse] = await Promise.all(RUNTIME_FILES.map(file => cache.match(RUNTIME_ROOT + file.name)));
  if (!moduleResponse || !wasmResponse) throw new Error("Local runtime files are missing. Reinstall the model.");
  const moduleUrl = URL.createObjectURL(await moduleResponse.blob().then(blob => new Blob([blob], { type: "text/javascript" })));
  const wasmUrl = URL.createObjectURL(await wasmResponse.blob());
  wasm.wasmPaths = { mjs: moduleUrl, wasm: wasmUrl };
  try {
    const extractor = await pipeline("feature-extraction", MODEL_ID, { revision: MODEL_REVISION, device: "wasm", dtype: "q8", local_files_only: true });
    return {
      async embed(text: string) {
        const tensor = await extractor(text, { pooling: "mean", normalize: true });
        if (tensor.data.length !== EMBEDDING_DIMENSIONS) throw new Error("Unexpected embedding dimensions.");
        return new Float32Array(tensor.data as Float32Array);
      },
      dispose: () => extractor.dispose(),
    };
  } finally {
    URL.revokeObjectURL(moduleUrl);
    URL.revokeObjectURL(wasmUrl);
  }
}
