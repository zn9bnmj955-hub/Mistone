import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyChanges, createRng, type Change, type EngineState } from "@orgasport/engine";
import { exec, makeState, resetOps } from "../../../../../packages/engine/src/test-helpers";

/**
 * Scores sent at the same moment (constat 39 de l'audit): a fake database reproduces the
 * optimistic lock of apply_tournament_changes (state_version) and the anti-duplicate on
 * client_op_id, with a small latency on each call. Retries wait on a fake clock with seeded
 * randomness, so the test is deterministic.
 */
const LOAD_MS = 3;
const RPC_MS = 4;

let current: EngineState;
let version = 0;
let applied: { version: number; clientOpId: string }[] = [];
let conflicts = 0;

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("@/lib/env", () => ({ env: { supabaseUrl: "http://localhost" } }));
vi.mock("@/lib/notifications/server", () => ({ notifyFromChanges: async () => {} }));
vi.mock("./load", () => ({
  loadTournament: async () => {
    // Snapshot taken when the read happens, like a database read.
    const snapshot = { meta: { id: "t1" }, version, state: current };
    await later(LOAD_MS);
    return snapshot;
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (_fn: string, args: { p_expected_version: number; p_action: { client_op_id: string; changes: Change[] } }) => {
      await later(RPC_MS);
      const dup = applied.find((a) => a.clientOpId === args.p_action.client_op_id);
      if (dup) return { data: { version, action_id: dup.version, duplicate: true }, error: null };
      if (args.p_expected_version !== version) {
        conflicts++;
        return { data: null, error: { message: "version_conflict" } };
      }
      current = applyChanges(current, args.p_action.changes);
      version++;
      applied.push({ version, clientOpId: args.p_action.client_op_id });
      return { data: { version, action_id: version, duplicate: false }, error: null };
    },
    from: () => {
      const q = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: null, error: null }),
      };
      return q;
    },
  }),
}));

const { executeCommand, retryDelay, MAX_ATTEMPTS } = await import("./execute");

const staff = { kind: "account" as const, userId: "u1", staffId: null, label: "Orga", canManageAccess: true };
const timing = (seed: string) => {
  const rng = createRng(seed);
  return { sleep: later, random: rng.next };
};

beforeEach(() => {
  vi.useFakeTimers();
  resetOps();
  current = exec(makeState({ teams: 20, status: "live" }), { type: "round.draw", bracket: "main", seed: "concurrency" });
  version = 0;
  applied = [];
  conflicts = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

describe("scores sent at the same moment", () => {
  it("accepts 10 concurrent scores: none lost, none applied twice", async () => {
    const matches = Object.values(current.matches).filter((m) => m.status !== "done" && m.sideA.length > 0 && m.sideB.length > 0);
    expect(matches.length).toBe(10);
    const start = Date.now();
    const ops = matches.map((m, i) => ({ matchId: m.id, clientOpId: `op-${i}` }));
    const all = Promise.all(
      ops.map((o, i) =>
        executeCommand({
          code: "ABCD",
          command: { type: "match.score", matchId: o.matchId, scoreA: 13, scoreB: i },
          clientOpId: o.clientOpId,
          actor: staff,
          timing: timing(o.clientOpId),
        }),
      ),
    );
    await vi.runAllTimersAsync();
    const results = await all;

    expect(results.every((r) => r.ok)).toBe(true);
    expect(conflicts).toBeGreaterThan(0); // they did collide, and the retries absorbed it
    // Each save took the next version, one after the other, each operation exactly once.
    expect(applied.map((a) => a.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(new Set(applied.map((a) => a.clientOpId)).size).toBe(10);
    // Every score is in the final state.
    ops.forEach((o, i) => expect(current.matches[o.matchId]).toMatchObject({ status: "done", scoreA: 13, scoreB: i }));
    // Short for the scoring table: everything settled in well under 3 s.
    expect(Date.now() - start).toBeLessThan(3000);
  });

  it("replaying the same operation at the same time saves it once", async () => {
    const match = Object.values(current.matches).find((m) => m.sideA.length > 0 && m.sideB.length > 0)!;
    const send = (seed: string) =>
      executeCommand({ code: "ABCD", command: { type: "match.score", matchId: match.id, scoreA: 13, scoreB: 4 }, clientOpId: "same-op", actor: staff, timing: timing(seed) });
    const all = Promise.all([send("a"), send("b"), send("c")]);
    await vi.runAllTimersAsync();
    const results = await all;
    expect(results.every((r) => r.ok)).toBe(true);
    expect(applied).toHaveLength(1);
    expect(results.filter((r) => r.ok && !r.duplicate)).toHaveLength(1);
  });
});

describe("retryDelay", () => {
  it("grows with each attempt, randomized within each step", () => {
    expect(retryDelay(1, () => 0)).toBe(25);
    expect(retryDelay(1, () => 1)).toBe(50);
    expect(retryDelay(2, () => 0)).toBe(50);
    expect(retryDelay(3, () => 1)).toBe(200);
    expect(retryDelay(4, () => 0.5)).toBe(300);
    expect(retryDelay(7, () => 1)).toBe(400);
  });

  it("6 to 8 attempts, at most about 2 s of waiting in total", () => {
    expect(MAX_ATTEMPTS).toBeGreaterThanOrEqual(6);
    expect(MAX_ATTEMPTS).toBeLessThanOrEqual(8);
    let worst = 0;
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) worst += retryDelay(attempt, () => 1);
    expect(worst).toBeLessThanOrEqual(2000);
  });
});
