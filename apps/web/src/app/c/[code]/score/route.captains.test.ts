import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Audit 38: two captains' entries that cross. Same score at the same time = one score;
 * "server busy" is not "invalid score"; a dispute is never replaced by "score sent".
 */

let matchStatus = "playing";
type Sub = { id: string; match_id: string; side: string; score_a: number; score_b: number; status: string; created_at: number };
const subs: Sub[] = [];
let seq = 0;
/** Fake executeCommand: one operation applied once (like `client_op_id unique`), BUSY on demand. */
const applied = new Set<string>();
const scored: string[] = [];
const flags: string[] = [];
let busy = false;
let refuseScore = false;
const executeCommand = vi.fn(async ({ command, clientOpId }: { command: { type: string; flag?: string }; clientOpId: string }) => {
  await Promise.resolve();
  if (busy) return { ok: false, error: { code: "BUSY" }, status: 409 };
  if (applied.has(clientOpId)) return { ok: true, version: 2, actionId: 1, changes: [], duplicate: true };
  if (command.type === "match.score" && refuseScore) return { ok: false, error: { code: "TIEBREAK_REQUIRED" }, status: 422 };
  applied.add(clientOpId);
  if (command.type === "match.score") scored.push(clientOpId);
  else flags.push(command.flag!);
  return { ok: true, version: 2, actionId: 1, changes: [{}], duplicate: false };
});

vi.mock("@/lib/tournament/load", () => ({
  loadTournament: async () => ({
    meta: { id: "t1", purged_at: null },
    state: {
      tournament: { status: "live", config: { scoreEntry: "captains" } },
      teams: { a: { id: "a", number: 3 }, b: { id: "b", number: 4 } },
      teamSecrets: { a: { code: "4821" }, b: { code: "1357" } },
      rules: { scoring: { kind: "points", target: 13 } },
    },
  }),
}));
vi.mock("@orgasport/engine", async (orig) => ({ ...(await orig<object>()), resolveScore: () => ({}) }));
vi.mock("@/terrain/view-model", () => ({
  teamTimeline: (_s: unknown, teamId: string) => teamId,
  currentMatch: (teamId: string) => ({ match: { id: "m1", status: matchStatus }, side: teamId === "a" ? "A" : "B", round: { phase: "elimination" } }),
}));
vi.mock("@/lib/tournament/execute", () => ({ executeCommand }));
vi.mock("@/lib/tournament/http", () => ({ clientIp: () => "1.2.3.4", rateLimit: async () => true, refundRateLimit: async () => {} }));

/** In-memory score_submissions (each call yields, so parallel requests interleave). */
function table() {
  return {
    insert: (row: Omit<Sub, "id" | "status" | "created_at"> & { status?: string }) => {
      const sub: Sub = { status: "pending", ...row, id: `s${++seq}`, created_at: seq };
      subs.push(sub);
      const done = Promise.resolve({ data: { id: sub.id }, error: null });
      return Object.assign(done, { select: () => ({ single: async () => { await Promise.resolve(); return { data: { id: sub.id }, error: null }; } }) });
    },
    select: () => {
      const f: { eq: [string, unknown][]; neq: [string, unknown][] } = { eq: [], neq: [] };
      const q = {
        eq: (k: string, v: unknown) => (f.eq.push([k, v]), q),
        neq: (k: string, v: unknown) => (f.neq.push([k, v]), q),
        order: () => q,
        limit: async (n: number) => {
          await Promise.resolve();
          const rows = subs
            .filter((s) => f.eq.every(([k, v]) => s[k as keyof Sub] === v) && f.neq.every(([k, v]) => s[k as keyof Sub] !== v))
            .sort((x, y) => y.created_at - x.created_at);
          return { data: rows.slice(0, n), error: null };
        },
      };
      return q;
    },
    update: (values: Partial<Sub>) => {
      const f: [string, unknown][] = [];
      const q = {
        eq: (k: string, v: unknown) => {
          f.push([k, v]);
          if (f.length === 2) for (const s of subs) if (f.every(([kk, vv]) => s[kk as keyof Sub] === vv)) Object.assign(s, values);
          return q;
        },
      };
      return q;
    },
  };
}
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: () => table() }) }));

const { POST } = await import("./route");

const send = (team: "a" | "b", us: number, them: number) =>
  POST(
    new NextRequest("http://localhost/c/FAN2/score", {
      method: "POST",
      body: new URLSearchParams({ equipe: team === "a" ? "3" : "4", us: String(us), them: String(them), code: team === "a" ? "4821" : "1357" }),
    }),
    { params: Promise.resolve({ code: "FAN2" }) },
  );
const msgOf = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("msg");

describe("POST /c/CODE/score: two captains (audit 38)", () => {
  beforeEach(() => {
    matchStatus = "playing";
    subs.length = 0;
    applied.clear();
    scored.length = 0;
    flags.length = 0;
    busy = false;
    refuseScore = false;
    executeCommand.mockClear();
  });

  it("the opponent's same score validates the match", async () => {
    expect(msgOf(await send("a", 13, 7))).toBe("sent");
    expect(msgOf(await send("b", 7, 13))).toBe("validated");
    expect(scored).toHaveLength(1);
    expect(subs.every((s) => s.status === "confirmed")).toBe(true);
  });

  it("two identical entries at the same time: one score, both told « validated »", async () => {
    const [ra, rb] = await Promise.all([send("a", 13, 7), send("b", 7, 13)]);
    expect([msgOf(ra), msgOf(rb)]).toEqual(["validated", "validated"]);
    const scores = executeCommand.mock.calls.filter(([c]) => c.command.type === "match.score");
    expect(scores).toHaveLength(2);
    // Same operation id on both sides: the database applies it once.
    expect(scores[0]![0].clientOpId).toBe(scores[1]![0].clientOpId);
    expect(scored).toHaveLength(1);
  });

  it("server busy (409): « try again », not « invalid score »", async () => {
    await send("a", 13, 7);
    busy = true;
    expect(msgOf(await send("b", 7, 13))).toBe("busy");
    expect(scored).toHaveLength(0);
    // Trying again works: the first captain's entry is still waiting.
    busy = false;
    expect(msgOf(await send("b", 7, 13))).toBe("validated");
    expect(scored).toHaveLength(1);
  });

  it("busy while sending the first entry: « try again » too", async () => {
    busy = true;
    expect(msgOf(await send("a", 13, 7))).toBe("busy");
  });

  it("different scores: dispute; a later entry never replaces it", async () => {
    await send("a", 13, 7);
    expect(msgOf(await send("b", 13, 7))).toBe("disputed");
    expect(flags).toEqual(["score_submitted", "disputed"]);
    matchStatus = "disputed";
    expect(msgOf(await send("a", 13, 7))).toBe("disputed");
    expect(msgOf(await send("b", 7, 13))).toBe("disputed");
    // Nothing more was run: only the scoring table settles a dispute.
    expect(flags).toEqual(["score_submitted", "disputed"]);
    expect(scored).toHaveLength(0);
    expect(subs.filter((s) => s.status === "pending")).toHaveLength(0);
  });

  it("same score refused by the engine (a draw in a knockout...): flagged for the table", async () => {
    refuseScore = true;
    await send("a", 13, 13);
    expect(msgOf(await send("b", 13, 13))).toBe("review");
    expect(flags).toEqual(["score_submitted", "disputed"]);
    expect(subs.every((s) => s.status === "disputed")).toBe(true);
  });
});
