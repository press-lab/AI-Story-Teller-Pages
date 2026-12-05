import { describe, expect, it } from "vitest";
import { includeVoiceAndProseRules, VOICE_AND_PROSE_RULES } from "./voiceAndProse";

describe("includeVoiceAndProseRules", () => {
  it("appends the block to wizard narration rules that lack it", () => {
    expect(includeVoiceAndProseRules("Custom rules.")).toBe(`Custom rules.\n\n${VOICE_AND_PROSE_RULES}`);
  });
  it("does not duplicate an existing block", () => {
    const once = includeVoiceAndProseRules("Custom rules.");
    expect(includeVoiceAndProseRules(once)).toBe(once);
  });
});
