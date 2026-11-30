// Each Play action sends one narration request. Enable follow-ups only if extra
// provider calls for rewrites, retries, evaluation, and automatic memory are acceptable.
export const ALLOW_TURN_FOLLOW_UP_REQUESTS = false;

// The continuity checker is independently opt-in. It can replace the narration
// and makes a separate provider request when its claim scan matches.
export const CONTINUITY_CHECK_ENABLED = false;
