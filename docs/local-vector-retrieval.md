# Local Semantic Retrieval

Local Semantic Retrieval is optional and starts disabled. It finds existing Story Cards by meaning alongside ordinary trigger matching. Install from **Settings → Local Semantic Retrieval**, then choose **Enable retrieval** or **Enable shadow mode**.

## Model and execution

- Model `sentence-transformers/all-MiniLM-L6-v2`, distributed as `Xenova/all-MiniLM-L6-v2`, revision `751bff37182d3f1213fa05d7196b954e230abad9`.
- Runtime `@huggingface/transformers@3.7.6` with lockfile-resolved `onnxruntime-web@1.22.0-dev.20250409-89f8206ba4`. The worker runs the q8 (INT8) model with a single WASM thread, mean pooling, L2 normalization, and 384-dimensional Float32 vectors.
- Install downloads 22,972,370 bytes of weights and 45,325,550 bytes of verified assets including tokenizer files and the WASM runtime. Only the install action requests these assets. Model and runtime load from the dedicated cache, and model inference never sends story text off-device.
- The dedicated worker performs serial model initialization, query and card embeddings, and cosine ranking. It yields between indexing chunks so a queued query gets the next slot. Inactive pages pause at operation boundaries. A running WASM operation may finish before the worker can observe a cancellation. The narration path still observes its deadline.

## Retrieval and context

For submit, the turn pipeline prepares the player message and runs input triggers before requesting candidates. Continue uses in-story history and keeps the existing provider cue. Regenerate builds the query from the revised transcript after removing the old answer. Out-of-character messages and inline author directions are excluded from query text. Recent messages and current input have byte bounds, with a fallback to the opening scene when the transcript has no in-story history.

The worker indexes eligible cards from the active adventure snapshot. Each chunk contains a bounded title/type/trigger heading and card text and fits below the model's 512-position input limit. Conceptually, each IndexedDB entry contains the adventure ID, card ID, chunk index, content hash, model ID and revision, and a Float32Array. Indexed content changes, imports, restores, branches, duplicate saves, and synchronization reconcile when their current snapshot becomes active. Queries validate hashes and eligibility before ranking. A card's best chunk determines its candidate score. Ties go to the lower Story Card ID.

The synchronous context builder joins candidates by Story Card ID in Section F. Normal priority, pins, protection, active state, manual policy, excerpt formatting, and budget rules determine inclusion. A card found exclusively by vectors can be included without providing new one-hop source text. Existing one-hop sources, the cap and sorting, and historical recall's card roster are preserved. Relationships still evaluate linked Characters after their final selection. Shadow mode runs the same query and displays its candidates with the ordinary provider payload.

Context Preview shows cosine scores, ordinary matches, inclusion, exclusions and retrieval time. **Rebuild Preview** computes a snapshot from the current adventure. **Show last sent context** returns to the primary narration request snapshot for the current adventure when retrieval ran, including the existing Continue cue. Existing narrator guard retry accounting is unchanged. A timeout, inactive page, stale request, or unavailable worker falls back to the ordinary payload before the provider call.

Experimental defaults are 3 candidates, minimum cosine 0.50, 4 relevant recent messages, and a 250 ms deadline. Settings exposes all four. Cosine is a similarity measure.

## Device storage

Adventures use the app's existing database. Vectors use `aist-semantic-vectors` and verified model assets use the separate `aist-semantic-model-v1` Cache Storage cache. Mode and tuning live in localStorage. Exports, backup, and GitHub save synchronization contain adventure data only. Vector and combined storage sizes in Settings are estimates. Progress is for the active adventure and updates when its current snapshot reconciles.

| Control | Effect |
| --- | --- |
| Install model | Downloads and verifies the pinned assets. Starts background indexing of the active adventure and keeps the selected retrieval mode. |
| Enable retrieval | Indexes cards and merges timely candidates into normal context selection. |
| Disable retrieval | Releases the worker. Keeps downloaded assets and the index. |
| Enable shadow mode | Runs and reports queries while keeping ordinary context assembly. |
| Offload model from memory | Releases the worker. Keeps all feature files. Enabled retrieval can reload when needed. |
| Offload model from device | Releases the worker, disables retrieval, and deletes cached assets. Keeps vectors for a future explicit reinstall. |
| Rebuild vector index | Clears derived vectors and schedules the active adventure for fresh indexing. Other adventures reconcile when opened with indexing active. |
| Clear vector index | Deletes vector rows. Background indexing stays paused until a relevant card/adventure change, explicit enablement, or rebuild. |
| Uninstall model and delete vector index | Cancels installation, releases the worker, disables retrieval, and deletes both feature-owned storage surfaces. |

The app handles foreground/background changes and does not rely on work continuing during browser suspension. Storage eviction may require an explicit reinstall. Large indexes and constrained devices may be slower. Browser worker memory pressure and mobile Safari behavior still need physical-device measurement.

## Benchmarks

Run `node scripts/benchmark-vector-retrieval.mjs --install --summary` from the repo. Set `VECTOR_BENCH_CHROME` for a different Chromium executable. The script uses a disposable desktop browser profile, installs through the same asset verification code, and exercises the worker on the two built-in adventure fixtures. For restricted networks, `VECTOR_BENCH_ASSETS` can point to a directory of the six exact public files listed in `embeddingModel.ts`, with the ONNX file stored as `model_quantized.onnx`. The fallback serves those files over loopback and still checks all hashes. It measures local installation only in that configuration. No providers are called.

The desktop Windows Chrome baseline used 24 queries across *Heir of the Dragon Throne* and *Dispatch (SDN Supers)*, including eight manually authored paraphrases and sixteen text-derived queries. Commercial-provider measurements and mobile Safari benchmarks were outside this run.

| Threshold | Expected card among candidates | Expected card for paraphrases | Total candidates |
| --- | ---: | ---: | ---: |
| 0.45 | 16 / 24 | 3 / 8 | 38 |
| 0.50 | 14 / 24 | 1 / 8 | 31 |
| 0.55 | 9 / 24 | 0 / 8 | 18 |

The ordinary context contained the expected card in 19 of 24 cases. These two fixtures share a lot of vocabulary and already match many targeted cards through ordinary context selection. The 0.50 threshold remains experimental. Lowering it retrieved more expected cards and more candidates overall.

| Measurement at 0.50 | Desktop Windows Chrome |
| --- | ---: |
| Verified asset install via loopback | 214 ms |
| Cold model ready, including worker startup | 752 ms |
| First fixture indexing, including initialization | 23 cards in 3.27 s |
| Second fixture indexing, warm model | 21 cards in 2.90 s |
| Warm retrieval | 10.3–23.3 ms, median 14.4 ms, p95 22.9 ms |
| Warm timeouts | 0 / 24 |
| Max delay above 25 ms main-thread timer cadence | 24.5 ms |
| Model cache | 43.23 MiB |
| Estimated vector data for both fixtures | 219.5 KiB |
| Estimated narration input change across 24 fixture requests | 0 to +326 tokens, mean +13.6 |
| Serialized payloads changed with retrieval enabled | 1 / 24 |
| Shadow payloads changed | 0 / 24 |

The serialized request comparison is a cache-reuse proxy. Actual cache-read tokens, cache hit rate, and billed cost per turn were not measured without provider traffic. The app's existing provider-usage and attempt displays continue to report those values when a provider supplies them. Adding a card can increase the actual input and change the reusable prompt prefix even though the same budget and caching rules apply.

## Integration scope

`chainedStoryCardTriggers.ts` accepts optional details for already-selected semantic-only destinations. It excludes those cards from source scanning while preserving the complete roster for historical recall, and reports an ordinary one-hop match when one already exists. This avoids duplicate inclusion and preserves existing chain behavior for all other callers. `vite.config.ts` uses ES module output for the worker's lazy Transformers.js chunk.
