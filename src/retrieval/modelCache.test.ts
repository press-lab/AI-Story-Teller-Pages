import { afterEach, expect, it, vi } from "vitest";
import { ASSET_ROOT } from "./embeddingModel";
import { deleteModelCache, downloadModel, modelStorage } from "./modelCache";

afterEach(() => vi.unstubAllGlobals());

it("requires an explicit download, rejects invalid bytes, and removes only its own cache", async () => {
  const unrelated = "other-model";
  const entries = new Map<string, Response>();
  const names = new Set([unrelated]);
  const cache = {
    match: vi.fn(async (url: string) => entries.get(url)),
    put: vi.fn(async (url: string, response: Response) => { entries.set(url, response); }),
  };
  const fetchAsset = vi.fn(async () => new Response("invalid"));
  vi.stubGlobal("fetch", fetchAsset);
  vi.stubGlobal("caches", {
    has: async (name: string) => names.has(name),
    open: async (name: string) => { names.add(name); return cache; },
    delete: async (name: string) => names.delete(name),
  });
  expect(await modelStorage()).toEqual({ installed: false, bytes: 0 });
  expect(fetchAsset).not.toHaveBeenCalled();
  await expect(downloadModel(new AbortController().signal, vi.fn())).rejects.toThrow("Unexpected asset size");
  expect(fetchAsset).toHaveBeenCalledWith(ASSET_ROOT + "config.json", expect.objectContaining({ credentials: "omit" }));
  expect(cache.put).not.toHaveBeenCalled();
  await deleteModelCache();
  expect([...names]).toEqual([unrelated]);
});

it("does not fetch an asset for a canceled installation", async () => {
  const fetchAsset = vi.fn();
  vi.stubGlobal("caches", { open: vi.fn(async () => ({})) });
  vi.stubGlobal("fetch", fetchAsset);
  const controller = new AbortController();
  controller.abort();
  await expect(downloadModel(controller.signal, vi.fn())).rejects.toThrow();
  expect(fetchAsset).not.toHaveBeenCalled();
});
