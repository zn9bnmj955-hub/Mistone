import { beforeEach, describe, expect, it } from "vitest";
import { poolLabels, poolTeams, qualifiers } from "./formats";
import { makeState, playToEnd, resetOps } from "./test-helpers";

/** Audit, finding 15: no pool of 2, and never a whole pool qualified. */
const noB = { consolation: { enabled: false, entry: "auto" as const }, consolationC: { enabled: false, entry: "auto" as const } };

describe("small pools", () => {
  beforeEach(() => resetOps());

  for (const [n, sizes] of [
    [5, [5]],
    [7, [4, 3]],
    [8, [4, 4]],
  ] as const) {
    it(`${n} teams in pools of 3: pools of ${sizes.join(" + ")}, played to the end`, () => {
      const s = playToEnd(makeState({ teams: n, config: { format: "pools_then_bracket", pools: { size: 3, qualifiers: 2, system: "gsl" }, ...noB } }), `small-${n}`);
      expect(poolLabels(s).map((l) => poolTeams(s, l).length).sort((a, b) => b - a)).toEqual([...sizes]);
      // Pools of 3 or 5 have no « 4 en 3 parties »: everyone meets everyone (each team plays the same number of games).
      const games = (id: string) => Object.values(s.matches).filter((m) => m.pool && [...m.sideA, ...m.sideB].includes(id)).length;
      for (const l of poolLabels(s)) {
        const members = poolTeams(s, l);
        const expected = members.length === 4 ? null : members.length - 1;
        if (expected !== null) for (const id of members) expect(games(id)).toBe(expected);
      }
      expect(qualifiers(s)).toHaveLength(2 * sizes.length);
      expect(s.tournament.status).toBe("finished");
    });
  }

  it("never qualifies a whole pool, even when the stored setting asks for it", () => {
    // 8 teams in pools of 6 → 4 + 4; 4 qualifiers asked: each pool sends 3.
    const s = playToEnd(makeState({ teams: 8, config: { format: "pools_then_bracket", pools: { size: 6, qualifiers: 4, system: "gsl" }, ...noB } }), "cap");
    const perPool = poolLabels(s).map((l) => [poolTeams(s, l).length, qualifiers(s).filter((q) => q.pool === l).length]);
    expect(perPool).toEqual([
      [4, 3],
      [4, 3],
    ]);
    expect(s.tournament.status).toBe("finished");
  });
});
