import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * B3: once a tournament is purged (purged_at set), nothing new may be attached to it —
 * a push subscription following it would never be deleted (the purge never runs twice).
 */

let tournament: Record<string, unknown> | null = null;
let existingSub: { id: string; user_id: string | null } | null = null;
let alreadyFollows = false;
let teamFollowers = 0;
const writes: { table: string; op: string; values: unknown }[] = [];

function query(table: string) {
  let head = false;
  const q = {
    select: (_cols?: string, opts?: { head?: boolean }) => ((head = !!opts?.head), q),
    // The awaited count query (select with head: true).
    then: (resolve: (v: unknown) => void) => resolve(head ? { count: teamFollowers, data: null, error: null } : { data: null, error: null }),
    eq: () => q,
    neq: () => q,
    maybeSingle: async () => {
      if (table === "tournaments") return { data: tournament };
      if (table === "teams") return { data: { id: "team-1" } };
      if (table === "push_subscriptions") return { data: existingSub };
      if (table === "push_targets") return { data: alreadyFollows ? { id: "target-1" } : null };
      return { data: null };
    },
    single: async () => ({ data: { id: "sub-1" }, error: null }),
    insert: (values: unknown) => (writes.push({ table, op: "insert", values }), q),
    update: (values: unknown) => (writes.push({ table, op: "update", values }), q),
    upsert: async (values: unknown) => (writes.push({ table, op: "upsert", values }), { error: null }),
  };
  return q;
}

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: query }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getClaims: async () => ({ data: null }) } }) }));
vi.mock("@/lib/tournament/http", async () => {
  const { NextResponse } = await import("next/server");
  return {
    json: (body: unknown, status = 200) => NextResponse.json(body, { status }),
    clientIp: () => "1.2.3.4",
    rateLimit: async () => true,
  };
});

const { POST } = await import("./route");

const FCM = "https://fcm.googleapis.com/fcm/send/abc";
const send = (endpoint = FCM) =>
  POST(
    new NextRequest("http://localhost/api/push/subscribe", {
      method: "POST",
      body: JSON.stringify({
        subscription: { endpoint, keys: { p256dh: "p".repeat(20), auth: "a".repeat(10) } },
        code: "PRG2",
        team: 3,
      }),
    }),
  );

describe("POST /api/push/subscribe and the purge (B3)", () => {
  beforeEach(() => {
    writes.length = 0;
    existingSub = null;
    alreadyFollows = false;
    teamFollowers = 0;
  });

  it("follows a team of a tournament that is not purged", async () => {
    tournament = { id: "t1", status: "live", purged_at: null };
    const res = await send();
    expect(res.status).toBe(200);
    expect(writes.some((w) => w.table === "push_targets" && w.op === "upsert")).toBe(true);
  });

  it("refuses a purged tournament and stores nothing (device, follow)", async () => {
    tournament = { id: "t1", status: "archived", purged_at: "2026-10-01T03:23:00.000Z" };
    const res = await send();
    expect(res.status).toBe(410);
    expect(writes.filter((w) => w.table === "push_subscriptions" || w.table === "push_targets")).toEqual([]);
  });

  it("refuses a closed (archived) tournament not yet purged", async () => {
    tournament = { id: "t1", status: "archived", purged_at: null };
    const res = await send();
    expect(res.status).toBe(410);
    expect(writes).toEqual([]);
  });
});

describe("POST /api/push/subscribe: push services and devices per team (audit 34)", () => {
  beforeEach(() => {
    writes.length = 0;
    existingSub = null;
    alreadyFollows = false;
    teamFollowers = 0;
    tournament = { id: "t1", status: "live", purged_at: null };
  });

  it("refuses an endpoint outside the browsers' push services (400, nothing stored)", async () => {
    const res = await send("https://evil.example/x");
    expect(res.status).toBe(400);
    expect(writes).toEqual([]);
  });

  it("accepts each browser's push service", async () => {
    for (const endpoint of [
      FCM,
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/QGx1",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
    ]) {
      expect((await send(endpoint)).status, endpoint).toBe(200);
    }
  });

  it("refuses a new device once the team has 20 followers (409, nothing stored)", async () => {
    teamFollowers = 20;
    const res = await send();
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "TOO_MANY_DEVICES", max: 20 } });
    expect(writes).toEqual([]);
  });

  it("still accepts a device that already follows a full team (renewed keys)", async () => {
    teamFollowers = 20;
    existingSub = { id: "sub-1", user_id: null };
    alreadyFollows = true;
    const res = await send();
    expect(res.status).toBe(200);
    expect(writes.some((w) => w.table === "push_subscriptions" && w.op === "update")).toBe(true);
  });

  it("accepts the 20th device", async () => {
    teamFollowers = 19;
    expect((await send()).status).toBe(200);
  });
});
