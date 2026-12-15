import { beforeEach, describe, expect, it, vi } from "vitest";

/** Constat 43: failures are recorded, and the public page safety net is limited. */

type Due = { id: string; short_code: string; state_version: number };
let due: Due[] = [];
const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
const playable = new Set<string>();
const rateLimit = vi.fn(async () => true);

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      if (fn === "due_auto_draws") return { data: args.p_code ? due.filter((t) => t.short_code === args.p_code) : due };
      return { data: null };
    },
  }),
}));
vi.mock("./http", () => ({ rateLimit }));
vi.mock("./execute", () => ({
  executeCommand: vi.fn(async ({ code }: { code: string }) =>
    playable.has(code) ? { ok: true } : { ok: false, error: { code: "NOT_ENOUGH_TEAMS" }, status: 422 },
  ),
}));

const { processDueDraws, safetyNetDraw } = await import("./auto-draw");
const failures = () => rpcCalls.filter((c) => c.fn === "record_auto_draw_failure").map((c) => c.args);

beforeEach(() => {
  due = [];
  rpcCalls.length = 0;
  playable.clear();
  rateLimit.mockClear();
  rateLimit.mockResolvedValue(true);
});

describe("processDueDraws", () => {
  it("draws the playable tournaments and records the failures with their version", async () => {
    due = [
      ...Array.from({ length: 21 }, (_, i) => ({ id: `empty-${i}`, short_code: `E${i}`, state_version: i })),
      { id: "ok", short_code: "PQ8P", state_version: 3 },
    ];
    playable.add("PQ8P");
    expect(await processDueDraws()).toEqual(["PQ8P"]);
    expect(failures()).toHaveLength(21);
    expect(failures()[4]).toEqual({ p_tournament: "empty-4", p_version: 4, p_error: "NOT_ENOUGH_TEAMS" });
    expect(rpcCalls[0]).toEqual({ fn: "due_auto_draws", args: { p_code: undefined, p_limit: 20 } });
  });
});

describe("safetyNetDraw (public page)", () => {
  const at = "2026-12-15T14:00:00.000Z";
  beforeEach(() => {
    due = [{ id: "ok", short_code: "PQ8P", state_version: 1 }];
    playable.add("PQ8P");
  });

  it("does nothing within 90 s of the draw time (the scheduler does it)", async () => {
    await safetyNetDraw("PQ8P", at, Date.parse(at) + 89_000);
    expect(rateLimit).not.toHaveBeenCalled();
    expect(rpcCalls).toHaveLength(0);
  });

  it("runs once the draw is late, limited to one call a minute per tournament", async () => {
    await safetyNetDraw("PQ8P", at, Date.parse(at) + 91_000);
    expect(rateLimit).toHaveBeenCalledWith("autodraw:PQ8P", 1, 60);
    expect(rpcCalls[0]).toEqual({ fn: "due_auto_draws", args: { p_code: "PQ8P", p_limit: 20 } });
    rpcCalls.length = 0;
    rateLimit.mockResolvedValue(false);
    await safetyNetDraw("PQ8P", at, Date.parse(at) + 95_000);
    expect(rpcCalls).toHaveLength(0);
  });
});
