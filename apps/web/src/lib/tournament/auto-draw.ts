import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { executeCommand } from "./execute";
import { rateLimit } from "./http";

/** Tournaments handled per call (cron tick or public page safety net). */
const BATCH = 20;
/** The public page triggers the safety net only this long after the draw time (the cron normally did it). */
export const SAFETY_NET_DELAY_MS = 90_000;

/**
 * Tournaments whose automatic first draw time has passed and that have not
 * been drawn yet. Called by /api/cron/tick (every minute in production) and,
 * as a safety net, after a public tournament page is served.
 *
 * Order and retries are decided in SQL (`due_auto_draws`): never-failed
 * tournaments first, then by draw time. A failure (not enough teams…) is
 * recorded, so abandoned tournaments are only tried again once they change or
 * after a growing delay, and never block the others.
 */
export async function processDueDraws(onlyCode?: string): Promise<string[]> {
  const admin = createAdminClient();
  const { data } = await admin.rpc("due_auto_draws", { p_code: onlyCode, p_limit: BATCH });
  const drawn: string[] = [];
  for (const t of data ?? []) {
    const res = await executeCommand({
      code: t.short_code,
      // Stable operation id: two ticks at the same time apply the draw once.
      clientOpId: autoDrawOpId(t.id),
      command: { type: "round.draw", bracket: "main", seed: `auto-${t.id}` },
      actor: null,
      source: "system",
    });
    if (res.ok) drawn.push(t.short_code);
    else await admin.rpc("record_auto_draw_failure", { p_tournament: t.id, p_version: t.state_version, p_error: res.error.code });
  }
  return drawn;
}

/**
 * Safety net of the public page /c/CODE (run after the response is sent):
 * only once the draw is more than 90 s late, and at most once a minute per
 * tournament, whatever the number of visitors.
 */
export async function safetyNetDraw(code: string, autoDrawAt: string, now = Date.now()): Promise<void> {
  if (!(Date.parse(autoDrawAt) + SAFETY_NET_DELAY_MS <= now)) return;
  if (!(await rateLimit(`autodraw:${code}`, 1, 60))) return;
  await processDueDraws(code);
}

function autoDrawOpId(tournamentId: string): string {
  // Turn the tournament id into a different, stable UUID.
  const hex = tournamentId.replace(/-/g, "");
  const flipped = [...hex].map((c) => (15 - parseInt(c, 16)).toString(16)).join("");
  const v = `${flipped.slice(0, 12)}4${flipped.slice(13, 16)}a${flipped.slice(17, 32)}`;
  return `${v.slice(0, 8)}-${v.slice(8, 12)}-${v.slice(12, 16)}-${v.slice(16, 20)}-${v.slice(20)}`;
}
