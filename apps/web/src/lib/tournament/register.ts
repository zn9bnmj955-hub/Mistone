import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Change } from "@orgasport/engine";
import { createAdminClient } from "@/lib/supabase/admin";
import { executeCommand } from "./execute";
import { loadTournament, type LoadedTournament } from "./load";
import { registrationWindow, teamShape, validateRegistration, type RegistrationInput, type RegistrationIssue } from "./registration-rules";

export * from "./registration-rules";

export type RegisterResult =
  | { ok: true; teamId: string; number: number; status: "registered" | "waitlist"; tournament: LoadedTournament; duplicate: boolean }
  | { ok: false; error: "not_found" | "closed" | "onsite_only" | "full" | "invalid" | "busy"; issues?: RegistrationIssue[] };

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Hidden token of the registration form: random, generated when the form is shown (audit, finding 35). */
export function newFormToken(): string {
  return randomBytes(24).toString("base64url");
}

const FORM_TOKEN = /^[A-Za-z0-9_-]{24,64}$/;
export function isFormToken(token: string | null | undefined): token is string {
  return typeof token === "string" && FORM_TOKEN.test(token);
}

/**
 * Operation id of a registration, derived from the form token and the tournament:
 * the same form sent twice (double click, slow network) is the same operation,
 * which the database applies once. UUID layout because `client_op_id` is a uuid.
 */
export function registrationOpId(tournamentId: string, formToken: string): string {
  const h = createHash("sha256").update(`registration:${tournamentId}:${formToken}`).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Device token of a registration without device cookie yet: the same for both sends of one form. */
export function deviceTokenFromForm(formToken: string): string {
  return createHash("sha256").update(`device:${formToken}`).digest("base64url");
}

type CreatedTeam = { teamId: string; number: number; status: "registered" | "waitlist" };

function createdTeam(changes: Change[]): CreatedTeam | null {
  const created = changes.find((c): c is Extract<Change, { op: "create" }> => c.op === "create" && c.entity === "team");
  if (!created) return null;
  const team = created.after as { id: string; number: number; status: string };
  return { teamId: team.id, number: team.number, status: team.status === "waitlist" ? "waitlist" : "registered" };
}

/**
 * The team created by an earlier send of the same form, if any (and not undone):
 * the answer is then the same confirmation, nothing is created nor overwritten.
 */
export async function findRegistration(tournamentId: string, clientOpId: string): Promise<CreatedTeam | null> {
  const { data } = await createAdminClient()
    .from("tournament_actions")
    .select("changes, undone_at")
    .eq("tournament_id", tournamentId)
    .eq("client_op_id", clientOpId)
    .maybeSingle();
  if (!data || data.undone_at) return null;
  return createdTeam((data.changes ?? []) as Change[]);
}

/**
 * Online registration: the team is created by the draw engine like any other
 * change (history, live updates, undo at the scoring table), then the private
 * part (contacts, licenses, account links) is written separately — it never
 * enters the engine state that public pages are built from.
 */
export async function registerOnline(
  code: string,
  input: RegistrationInput,
  opts: { userId?: string | null; deviceToken?: string | null; formToken?: string | null } = {},
): Promise<RegisterResult> {
  const loaded = await loadTournament(code);
  if (!loaded) return { ok: false, error: "not_found" };
  // Second send of the same form: same confirmation, checked before the window (the first send may have filled the last place).
  const clientOpId = isFormToken(opts.formToken) ? registrationOpId(loaded.meta.id, opts.formToken) : randomUUID();
  if (isFormToken(opts.formToken)) {
    const prior = await findRegistration(loaded.meta.id, clientOpId);
    if (prior) return { ok: true, ...prior, tournament: loaded, duplicate: true };
  }
  const active = Object.values(loaded.state.teams).filter((t) => t.status !== "waitlist" && t.status !== "withdrawn").length;
  const window = registrationWindow(loaded.meta, active, Date.now());
  if (window === "closed" || window === "onsite_only" || window === "full") return { ok: false, error: window };

  const shape = teamShape(loaded.meta, loaded.sport);
  const issues = validateRegistration(input, shape, loaded.sport);
  if (issues.length) return { ok: false, error: "invalid", issues };

  const result = await executeCommand({
    code,
    command: {
      type: "team.create",
      name: input.teamName || null,
      club: input.club || null,
      players: input.players.map((p) => ({ firstName: p.firstName, lastName: p.lastName })),
      source: "online",
      refuseIfFull: !loaded.meta.waitlist_enabled,
    },
    clientOpId,
    actor: null,
    source: "online",
  });
  if (!result.ok) return { ok: false, error: result.status === 409 ? "busy" : result.error.code === "TOURNAMENT_FULL" ? "full" : "closed" };

  if (result.duplicate) {
    // Sent twice at the same time: the other send created the team (and writes its contacts).
    const prior = await findRegistration(loaded.meta.id, clientOpId);
    return prior ? { ok: true, ...prior, tournament: loaded, duplicate: true } : { ok: false, error: "busy" };
  }
  const team = createdTeam(result.changes);
  if (!team) return { ok: false, error: "busy" };

  const { error } = await createAdminClient().rpc("register_team_private", {
    p_team: team.teamId,
    p: {
      captain_name: input.captain.name,
      captain_phone: input.captain.phone ?? "",
      captain_email: input.captain.email ?? "",
      user_id: opts.userId ?? "",
      accepted_rules_at: new Date().toISOString(),
      device_token_hash: opts.deviceToken ? hashDeviceToken(opts.deviceToken) : "",
      players: input.players.map((p, i) => ({
        position: i + 1,
        license: p.license ?? "",
        category: p.category ?? "",
        substitute: i >= shape.players,
        // The account holder is the first player when they register their own team.
        user_id: i === 0 && opts.userId && input.selfIsFirstPlayer ? opts.userId : "",
      })),
    },
  });
  if (error) console.error("register_team_private failed", team.teamId, error.message);

  return { ok: true, ...team, tournament: loaded, duplicate: false };
}
