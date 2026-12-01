/**
 * AIST persistent debug logging.
 *
 * DEFAULT: true — enabled on 2026-11-30 so completed memory evaluations keep
 * their per-note decisions and rejection reasons while Relationship updates
 * are being diagnosed. This makes saves larger.
 *
 * To disable detailed logging:
 * 1. Change this value to false.
 * 2. Rebuild and redeploy the application.
 * 3. New memory evaluations and updates will omit debug history.
 *
 * Changing this flag does not recreate past logs.
 * This switch does not disable memory processing,
 * gameplay state, recovery, or API accounting.
 */
export const MEMORY_DEBUG_LOGGING = true;
