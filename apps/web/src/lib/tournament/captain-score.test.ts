import { describe, expect, it } from "vitest";
import { captainScoreOpId } from "./captain-score";

describe("captainScoreOpId (audit 38)", () => {
  it("is the same uuid for both captains, whatever the order of the entries", () => {
    const a = captainScoreOpId("m1", 13, 7, ["s1", "s2"]);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(captainScoreOpId("m1", 13, 7, ["s2", "s1"])).toBe(a);
  });
  it("changes with the match, the score and the entries (a reopened match entered again)", () => {
    const a = captainScoreOpId("m1", 13, 7, ["s1", "s2"]);
    expect(captainScoreOpId("m2", 13, 7, ["s1", "s2"])).not.toBe(a);
    expect(captainScoreOpId("m1", 13, 8, ["s1", "s2"])).not.toBe(a);
    expect(captainScoreOpId("m1", 13, 7, ["s3", "s4"])).not.toBe(a);
  });
});
