import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Notifications sent twice (constat 41): two `dispatchQueued` running at the same time (the
 * one started after an action and the cron's) on the REAL local database. Rows are reserved by
 * `claim_notifications` ("for update skip locked"): every row is sent exactly once.
 * Skipped when the local Supabase is not running.
 */
function loadLocalEnv() {
  try {
    const text = readFileSync(new URL("../../../.env.local", import.meta.url), "utf8");
    for (const line of text.split("\n")) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && process.env[m[1]!] === undefined) process.env[m[1]!] = m[2]!.replace(/^"(.*)"$/, "$1");
    }
  } catch {
    /* no local file: the test is skipped below */
  }
}
loadLocalEnv();

async function databaseUp(): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url || !process.env.SUPABASE_SECRET_KEY) return false;
  try {
    const res = await fetch(`${url}/rest/v1/`, { headers: { apikey: process.env.SUPABASE_SECRET_KEY }, signal: AbortSignal.timeout(2000) });
    return res.status < 500;
  } catch {
    return false;
  }
}
const up = await databaseUp();

const sentTo: string[] = [];
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/email", () => ({
  sendEmail: async ({ to }: { to: string }) => {
    sentTo.push(`email:${to}`);
    await later(20); // slow provider: both dispatches are in flight at the same time
    return { ok: true };
  },
}));
vi.mock("web-push", () => ({
  default: {
    setVapidDetails: () => {},
    sendNotification: async (sub: { endpoint: string }) => {
      sentTo.push(`push:${sub.endpoint}`);
      await later(20);
    },
  },
}));

const { createAdminClient } = await import("@/lib/supabase/admin");
const { dispatchQueued } = await import("./server");

const EMAILS = 30;
const PUSHES = 10;
let tournamentId = "";
const subIds: string[] = [];

describe.skipIf(!up)("dispatchQueued in parallel (real local database)", () => {
  beforeAll(async () => {
    const admin = createAdminClient();
    const { data: club } = await admin.from("clubs").select("id").limit(1).single();
    const { data: t, error } = await admin
      .from("tournaments")
      .insert({ club_id: club!.id, sport_slug: "petanque", name: "Test envoi unique des notifications" })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    tournamentId = t!.id;
    const stamp = Date.now();
    const { data: subs } = await admin
      .from("push_subscriptions")
      .insert(Array.from({ length: PUSHES }, (_, i) => ({ endpoint: `https://push.example.invalid/${stamp}/${i}`, p256dh: "k", auth: "a" })))
      .select("id");
    subIds.push(...subs!.map((s) => s.id));
    const rows = [
      ...Array.from({ length: EMAILS }, (_, i) => ({ channel: "email" as const, email: `joueur${i}@example.org`, dedupe_key: `claim-test:${stamp}:e${i}` })),
      ...subIds.map((id, i) => ({ channel: "push" as const, push_subscription_id: id, dedupe_key: `claim-test:${stamp}:p${i}` })),
    ].map((r) => ({ ...r, template: "your_turn", tournament_id: tournamentId, title: "Test", body: "À vous de jouer", url: "http://localhost:3000/c/TEST" }));
    const { error: insertError } = await admin.from("notifications").insert(rows);
    if (insertError) throw new Error(insertError.message);
  });

  afterAll(async () => {
    const admin = createAdminClient();
    if (subIds.length) await admin.from("push_subscriptions").delete().in("id", subIds);
    if (tournamentId) await admin.from("tournaments").delete().eq("id", tournamentId);
  });

  it("sends each row exactly once", async () => {
    // Small batches so that both senders take several rows each.
    const [a, b] = await Promise.all([
      dispatchQueued({ tournamentId, limit: 25 }),
      dispatchQueued({ tournamentId, limit: 25 }),
    ]);
    // Whatever was left (at most 50 claimed by the first two calls) goes out on a third pass.
    const c = await dispatchQueued({ tournamentId, limit: 25 });
    expect(a.failed + b.failed + c.failed).toBe(0);
    expect(a.sent + b.sent + c.sent).toBe(EMAILS + PUSHES);
    expect(a.sent).toBeGreaterThan(0);
    expect(b.sent).toBeGreaterThan(0);
    expect(sentTo).toHaveLength(EMAILS + PUSHES);
    expect(new Set(sentTo).size).toBe(EMAILS + PUSHES);

    const { data } = await createAdminClient().from("notifications").select("status, attempts, claimed_at").eq("tournament_id", tournamentId);
    expect(data).toHaveLength(EMAILS + PUSHES);
    expect(data!.every((n) => n.status === "sent" && n.attempts === 1 && n.claimed_at === null)).toBe(true);
    // Nothing left to send.
    expect(await dispatchQueued({ tournamentId })).toEqual({ sent: 0, failed: 0 });
  });
});
