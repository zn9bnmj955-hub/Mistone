import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Change } from "@orgasport/engine";
import { createAdminClient } from "@/lib/supabase/admin";
import { executeCommand, undoAction } from "./execute";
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

/** A stable uuid derived from a text (layout of a v4 uuid, because `client_op_id` is a uuid). */
function uuidFrom(text: string): string {
  const h = createHash("sha256").update(text).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Operation id of a registration, derived from the form token and the tournament:
 * the same form sent twice (double click, slow network) is the same operation,
 * which the database applies once.
 */
export function registrationOpId(tournamentId: string, formToken: string): string {
  return uuidFrom(`registration:${tournamentId}:${formToken}`);
}

/**
 * A registration cancelled because its private part could not be saved (audit, finding 36)
 * may be sent again with the same form: that new try is the next operation of a chain, so
 * a double click of the new try is still one team.
 */
export const nextRegistrationOpId = (opId: string) => uuidFrom(`retry:${opId}`);
/** Operation that cancels a registration (undo, or withdrawal when it cannot be undone). */
export const cancelRegistrationOpId = (opId: string) => uuidFrom(`cancel:${opId}`);
/** At most this many tries of one form (each cancelled one costs a few queries to skip). */
const MAX_TRIES = 5;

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

async function actionByOp(tournamentId: string, clientOpId: string) {
  const { data } = await createAdminClient()
    .from("tournament_actions")
    .select("changes, undone_at")
    .eq("tournament_id", tournamentId)
    .eq("client_op_id", clientOpId)
    .maybeSingle();
  return data;
}

/**
 * Follows the chain of tries of one form: the first try not cancelled. `prior` is the team
 * it created (the answer is then the same confirmation), null when that try is still to do.
 */
async function resolveRegistration(tournamentId: string, firstOpId: string): Promise<{ opId: string; prior: CreatedTeam | null } | null> {
  let opId = firstOpId;
  for (let i = 0; i < MAX_TRIES; i++) {
    const action = await actionByOp(tournamentId, opId);
    if (!action) return { opId, prior: null };
    const cancelled = !!action.undone_at || !!(await actionByOp(tournamentId, cancelRegistrationOpId(opId)));
    if (!cancelled) return { opId, prior: createdTeam((action.changes ?? []) as Change[]) };
    opId = nextRegistrationOpId(opId);
  }
  return null;
}

/**
 * The team created by an earlier send of the same form, if any (and not cancelled):
 * the answer is then the same confirmation, nothing is created nor overwritten.
 */
export async function findRegistration(tournamentId: string, clientOpId: string): Promise<CreatedTeam | null> {
  return (await resolveRegistration(tournamentId, clientOpId))?.prior ?? null;
}

/** Contacts, licenses and account links; tried twice (the function only updates rows: safe to repeat). */
async function savePrivatePart(teamId: string, p: Record<string, unknown>): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 200));
    const { error } = await createAdminClient().rpc("register_team_private", { p_team: teamId, p } as never);
    if (!error) return true;
    console.error("register_team_private failed", teamId, attempt + 1, error.message);
  }
  return false;
}

/**
 * The team was created but its private part could not be saved: the club would have a team
 * without contacts nor licenses. It is removed by undoing its creation (nothing stays, the
 * place is free, the history keeps both lines); if a later action already touched it, it is
 * withdrawn instead (the place is free all the same).
 */
async function cancelRegistration(code: string, opId: string, actionId: number, teamId: string): Promise<void> {
  const clientOpId = cancelRegistrationOpId(opId);
  const undone = await undoAction({ code, actionId, clientOpId, actor: null, source: "online" });
  if (undone.ok) return;
  console.error("registration undo failed", teamId, undone.error.code);
  const withdrawn = await executeCommand({
    code,
    command: { type: "team.setStatus", teamId, status: "withdrawn" },
    clientOpId,
    actor: null,
    source: "online",
  });
  if (!withdrawn.ok) console.error("registration withdrawal failed", teamId, withdrawn.error.code);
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
  let clientOpId: string = randomUUID();
  if (isFormToken(opts.formToken)) {
    const tries = await resolveRegistration(loaded.meta.id, registrationOpId(loaded.meta.id, opts.formToken));
    if (!tries) return { ok: false, error: "busy" };
    if (tries.prior) return { ok: true, ...tries.prior, tournament: loaded, duplicate: true };
    clientOpId = tries.opId;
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
    const prior = (await resolveRegistration(loaded.meta.id, clientOpId))?.prior;
    return prior ? { ok: true, ...prior, tournament: loaded, duplicate: true } : { ok: false, error: "busy" };
  }
  const team = createdTeam(result.changes);
  if (!team) return { ok: false, error: "busy" };

  const saved = await savePrivatePart(team.teamId, {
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
  });
  if (!saved) {
    // Audit, finding 36: never "registered" without contacts nor licenses. The same form can be sent again.
    await cancelRegistration(code, clientOpId, result.actionId, team.teamId);
    return { ok: false, error: "busy" };
  }

  return { ok: true, ...team, tournament: loaded, duplicate: false };
}
