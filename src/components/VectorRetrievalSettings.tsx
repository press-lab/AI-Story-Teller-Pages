import type { useVectorRetrieval } from "../hooks/useVectorRetrieval";

export function VectorRetrievalSettings({ retrieval }: { retrieval: ReturnType<typeof useVectorRetrieval> }) {
  const { state, service } = retrieval;
  const installed = state.installation === "installed";
  const size = (bytes: number) => (bytes / 1024 ** 2).toFixed(2) + " MiB";
  return (
    <section className="panel">
      <h2>Local Semantic Retrieval</h2>
      <p>Find relevant Story Cards on this device. Install downloads the pinned INT8 model and its WebAssembly runtime.</p>
      <dl>
        <dt>Model</dt><dd>{state.installation} · {state.loaded ? "loaded" : "unloaded"}</dd>
        <dt>Retrieval</dt><dd>{state.settings.mode}</dd>
        <dt>Model assets</dt><dd>{size(state.modelBytes)}</dd>
        <dt>Vector index (estimated)</dt><dd>{size(state.vectorBytes)}</dd>
        <dt>Total storage (estimated)</dt><dd>{size(state.vectorBytes + state.modelBytes)}</dd>
        <dt>Indexed Story Cards in active adventure</dt><dd>{state.hasActiveAdventure ? state.progress.indexed : "—"}</dd>
        <dt>Pending Story Cards in active adventure</dt><dd>{state.hasActiveAdventure ? state.progress.pending : "—"}</dd>
        <dt>Indexing progress</dt><dd>{state.hasActiveAdventure ? <progress aria-label="Story Card indexing progress" max={Math.max(1, state.progress.indexed + state.progress.pending)} value={state.progress.indexed} /> : "—"}</dd>
        <dt>Last retrieval</dt><dd>{state.lastRetrieval ? state.lastRetrieval.durationMs.toFixed(1) + " ms" : "—"}</dd>
      </dl>
      {state.download && <p role="status">Installing model assets ({state.download.complete}/{state.download.total})</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {state.indexError && <p role="alert">Indexing error — {state.indexError}</p>}
      {state.lastRetrieval?.error && <p role="status">Retrieval — {state.lastRetrieval.error}</p>}
      <div className="editor-command-bar">
        <button type="button" disabled={state.managing || installed} onClick={() => void service.install()}>Install model</button>
        <button type="button" disabled={state.managing || !installed || state.settings.mode === "enabled"} onClick={() => service.setMode("enabled")}>Enable retrieval</button>
        <button type="button" disabled={state.managing || state.settings.mode === "disabled"} onClick={() => service.setMode("disabled")}>Disable retrieval</button>
        <button type="button" disabled={state.managing || !installed || state.settings.mode === "shadow"} onClick={() => service.setMode("shadow")}>Enable shadow mode</button>
        <button type="button" disabled={state.managing || !installed} onClick={service.offloadMemory}>Offload model from memory</button>
        <button type="button" disabled={!state.managing && state.modelBytes === 0} onClick={() => void service.offloadDevice()}>Offload model from device</button>
        <button type="button" disabled={state.managing || !installed} onClick={() => void service.resetIndex(true)}>Rebuild vector index</button>
        <button type="button" disabled={state.managing} onClick={() => void service.resetIndex(false)}>Clear vector index</button>
        <button type="button" onClick={() => void service.uninstall()}>Uninstall model and delete vector index</button>
      </div>
      <details>
        <summary>Retrieval tuning</summary>
        <label>Maximum candidates <input type="number" min="1" max="20" value={state.settings.maxCandidates} onChange={event => service.configure({ maxCandidates: event.target.valueAsNumber })} /></label>
        <label>Minimum cosine similarity <input type="number" min="0" max="1" step="0.01" value={state.settings.minSimilarity} onChange={event => service.configure({ minSimilarity: event.target.valueAsNumber })} /></label>
        <label>Recent in-story messages <input type="number" min="1" max="8" value={state.settings.historyMessages} onChange={event => service.configure({ historyMessages: event.target.valueAsNumber })} /></label>
        <label>Maximum wait (ms) <input type="number" min="25" max="2000" step="25" value={state.settings.waitMs} onChange={event => service.configure({ waitMs: event.target.valueAsNumber })} /></label>
      </details>
    </section>
  );
}
