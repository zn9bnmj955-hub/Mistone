import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyChanges, type Change, type EngineState } from "@orgasport/engine";
import { requireSport } from "@orgasport/sports";
import { makeState } from "../../../../../packages/engine/src/test-helpers";

/**
 * Audit, finding 35: the same registration form sent twice (double click, slow
 * network) creates one team, and both sends get the same confirmation. Real
 * engine + executeCommand, fake database that behaves like apply_tournament_changes
 * (same client_op_id = no-op, optimistic version lock).
 */
let current: EngineState;
let version = 1;
type Action = { id: number; tournament_id: string; type: string; client_op_id: string; changes: Change[]; undone_at: string | null };
let actions: Action[] = [];
const privateCalls: { p_team: string; p: Record<string, unknown> }[] = [];
/** Number of the next register_team_private calls that fail (audit, finding 36). */
let privateFailures = 0;

const meta = {
  id: "t1",
  short_code: "REG2",
  status: "published",
  registration_mode: "online",
  registration_closes_at: null,
  max_teams: 1,
  waitlist_enabled: false,
  team_format: "doublette",
  eligibility: "open",
  category: "all",
  config: {},
  purged_at: null,
};

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("@/lib/env", () => ({ env: { supabaseUrl: "http://localhost" } }));
vi.mock("@/lib/notifications/server", () => ({ notifyFromChanges: async () => {} }));
vi.mock("./load", () => ({
  loadTournament: async () => ({ meta, version, state: current, sport: requireSport("petanque") }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      await Promise.resolve();
      if (fn === "register_team_private") {
        if (privateFailures > 0) {
          privateFailures -= 1;
          return { data: null, error: { message: "connection reset" } };
        }
        privateCalls.push(args as (typeof privateCalls)[number]);
        return { data: null, error: null };
      }
      const action = args.p_action as { type: string; client_op_id: string; changes: Change[]; undoes?: number };
      const dup = actions.find((a) => a.client_op_id === action.client_op_id);
      if (dup) return { data: { version, action_id: dup.id, duplicate: true }, error: null };
      if (args.p_expected_version !== version) return { data: null, error: { message: "version_conflict" } };
      current = applyChanges(current, action.changes);
      version += 1;
      if (action.undoes) actions.find((a) => a.id === action.undoes)!.undone_at = "now";
      const id = actions.length + 1;
      actions.push({ id, tournament_id: args.p_tournament as string, type: action.type, client_op_id: action.client_op_id, changes: action.changes, undone_at: null });
      return { data: { version, action_id: id, duplicate: false }, error: null };
    },
    from: () => {
      const filters: ((a: Action) => boolean)[] = [];
      const rows = () => actions.filter((a) => filters.every((f) => f(a)));
      const q = {
        select: () => q,
        eq: (k: keyof Action, v: unknown) => (filters.push((a) => a[k] === v), q),
        neq: (k: keyof Action, v: unknown) => (filters.push((a) => a[k] !== v), q),
        gt: (k: keyof Action, v: number) => (filters.push((a) => (a[k] as number) > v), q),
        is: (k: keyof Action, v: null) => (filters.push((a) => a[k] === v), q),
        order: () => q,
        then: (ok: (r: { data: Action[]; error: null }) => unknown) => Promise.resolve({ data: rows(), error: null }).then(ok),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
      };
      return q;
    },
  }),
}));

const { registerOnline, registrationOpId, isFormToken, newFormToken, deviceTokenFromForm } = await import("./register");

const input = (lastName = "Martin") => ({
  players: [
    { firstName: "Léa", lastName },
    { firstName: "Paul", lastName },
  ],
  captain: { name: `Léa ${lastName}`, phone: "06 12 34 56 78", email: null },
  acceptedRules: true,
});
const teams = () => Object.values(current.teams);

describe("registration form token", () => {
  beforeEach(() => {
    current = makeState({ teams: 0, status: "published" });
    version = 1;
    actions = [];
    privateCalls.length = 0;
    privateFailures = 0;
  });

  it("is random, and its operation id is a stable uuid tied to the tournament", () => {
    const a = newFormToken();
    expect(isFormToken(a)).toBe(true);
    expect(a).not.toBe(newFormToken());
    expect(isFormToken("court")).toBe(false);
    expect(isFormToken('"><script>')).toBe(false);
    const op = registrationOpId("t1", a);
    expect(op).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(registrationOpId("t1", a)).toBe(op);
    expect(registrationOpId("t2", a)).not.toBe(op);
    expect(deviceTokenFromForm(a)).toBe(deviceTokenFromForm(a));
    expect(deviceTokenFromForm(a)).not.toBe(a);
  });

  it("two identical sends one after the other: one team, the same confirmation, contacts written once", async () => {
    const formToken = newFormToken();
    const first = await registerOnline("REG2", input(), { formToken });
    const second = await registerOnline("REG2", input(), { formToken });
    expect(first).toMatchObject({ ok: true, duplicate: false });
    // The tournament is now full (max 1 team): the second send is still the same confirmation.
    expect(second).toMatchObject({ ok: true, duplicate: true });
    if (!first.ok || !second.ok) throw new Error("unreachable");
    expect([second.number, second.teamId, second.status]).toEqual([first.number, first.teamId, first.status]);
    expect(teams()).toHaveLength(1);
    expect(privateCalls).toHaveLength(1);
  });

  it("two identical sends at the same time: one team, the same confirmation, contacts written once", async () => {
    const formToken = newFormToken();
    const [a, b] = await Promise.all([registerOnline("REG2", input(), { formToken }), registerOnline("REG2", input(), { formToken })]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) throw new Error("unreachable");
    expect(a.number).toBe(b.number);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    expect(teams()).toHaveLength(1);
    expect(privateCalls).toHaveLength(1);
  });

  it("the same token with other data neither creates a second team nor overwrites the first", async () => {
    meta.max_teams = 4;
    const formToken = newFormToken();
    const first = await registerOnline("REG2", input("Martin"), { formToken });
    const again = await registerOnline("REG2", input("Durand"), { formToken });
    expect(again).toMatchObject({ ok: true, duplicate: true, number: first.ok ? first.number : -1 });
    expect(teams()).toHaveLength(1);
    expect(Object.values(current.players).map((p) => p.lastName)).toEqual(["Martin", "Martin"]);
    expect(privateCalls).toHaveLength(1);
    expect(privateCalls[0]!.p.captain_name).toBe("Léa Martin");
    meta.max_teams = 1;
  });

  it("two different forms are two teams", async () => {
    meta.max_teams = 4;
    await registerOnline("REG2", input("Martin"), { formToken: newFormToken() });
    await registerOnline("REG2", input("Durand"), { formToken: newFormToken() });
    expect(teams()).toHaveLength(2);
    expect(privateCalls).toHaveLength(2);
    meta.max_teams = 1;
  });
});

describe("private part not saved (audit, finding 36)", () => {
  beforeEach(() => {
    current = makeState({ teams: 0, status: "published" });
    version = 1;
    actions = [];
    privateCalls.length = 0;
    privateFailures = 0;
    meta.max_teams = 1;
  });
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => {});

  it("one failure: tried again, the team is registered with its contacts", async () => {
    const log = quiet();
    privateFailures = 1;
    const res = await registerOnline("REG2", input(), { formToken: newFormToken() });
    expect(res).toMatchObject({ ok: true, duplicate: false, number: 1 });
    expect(teams()).toHaveLength(1);
    expect(privateCalls).toHaveLength(1);
    expect(privateCalls[0]!.p_team).toBe(teams()[0]!.id);
    log.mockRestore();
  });

  it("two failures: no team stays, the place is free, the answer is busy; the same form sent again succeeds", async () => {
    const log = quiet();
    privateFailures = 2;
    const formToken = newFormToken();
    const failed = await registerOnline("REG2", input(), { formToken });
    expect(failed).toEqual({ ok: false, error: "busy" });
    expect(teams()).toHaveLength(0);
    expect(Object.keys(current.players)).toHaveLength(0);
    expect(Object.keys(current.registrations)).toHaveLength(0);
    // The creation is undone in the history (by the online registration, not by a person).
    expect(actions.map((a) => [a.type, !!a.undone_at])).toEqual([
      ["team.create", true],
      ["undo", false],
    ]);
    expect(privateCalls).toHaveLength(0);

    // "Réessayez": the same form (same token) is a new try, not the cancelled one.
    const again = await registerOnline("REG2", input(), { formToken });
    expect(again).toMatchObject({ ok: true, duplicate: false });
    expect(teams()).toHaveLength(1);
    expect(privateCalls).toHaveLength(1);
    // The tournament (1 place) is full: a double click of the new try is the same confirmation.
    const twice = await registerOnline("REG2", input(), { formToken });
    expect(twice).toMatchObject({ ok: true, duplicate: true, number: again.ok ? again.number : -1 });
    expect(teams()).toHaveLength(1);
    expect(privateCalls).toHaveLength(1);
    log.mockRestore();
  });

  it("a cancelled try is not a confirmation for the page either", async () => {
    const { findRegistration } = await import("./register");
    const log = quiet();
    privateFailures = 2;
    const formToken = newFormToken();
    await registerOnline("REG2", input(), { formToken });
    expect(await findRegistration("t1", registrationOpId("t1", formToken))).toBeNull();
    const again = await registerOnline("REG2", input(), { formToken });
    expect(await findRegistration("t1", registrationOpId("t1", formToken))).toMatchObject({ number: again.ok ? again.number : -1 });
    log.mockRestore();
  });
});
