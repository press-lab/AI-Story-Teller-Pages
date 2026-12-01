/**
 * AIST persistent debug logging.
 *
 * A Settings switch ("Keep detailed memory decisions (debug)"), OFF by default.
 * The choice is stored in this browser's localStorage, never in adventure JSON.
 *
 * While ON, new memory evaluations keep per-note findings, decisions and
 * rejection reasons, and saves grow larger. Every consumer reads this value
 * at call time, so a change takes effect immediately.
 *
 * Changing this switch does not recreate past logs.
 * This switch does not disable memory processing,
 * gameplay state, recovery, or API accounting.
 */
const STORAGE_KEY = "aist-memory-debug-logging";

function storedSetting(): boolean {
  try { return localStorage.getItem(STORAGE_KEY) === "true"; } catch { return false; }
}

/** Off unless the user turns it on in Settings. Read at call time by every consumer. */
export let MEMORY_DEBUG_LOGGING = storedSetting();

export function setMemoryDebugLogging(enabled: boolean): void {
  MEMORY_DEBUG_LOGGING = enabled;
  try { localStorage.setItem(STORAGE_KEY, String(enabled)); } catch { /* private/restricted mode */ }
}
