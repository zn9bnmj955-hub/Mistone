import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireSport } from "@orgasport/sports";

/** Lot 2, T5: a registration sent to a finished or closed tournament is refused with a clear message (no 500). */

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
let status = "finished";
let purgedAt: string | null = null;
const registerOnline = vi.fn();
const rateLimit = vi.fn<(key: string, max: number, windowSeconds: number) => Promise<boolean>>(async () => true);
const verifyTurnstile = vi.fn<(token: string | null, ip?: string | null) => Promise<boolean>>(async () => true);
let ip = "1.2.3.4";
vi.mock("@/lib/tournament/load", () => ({
  loadTournament: async () => ({
    meta: {
      id: "t1", short_code: "FAN2", name: "Concours fini", status, starts_at: "2026-10-12T12:00:00Z", registration_mode: "online",
      registration_closes_at: null, max_teams: null, waitlist_enabled: false, team_format: "doublette", eligibility: "open",
      category: "all", config: {}, name_display: "full", fee_cents: 0, fee_per: "team", club: null, rules_pdf_path: null, purged_at: purgedAt,
    },
    sport: requireSport("petanque"),
    state: { teams: {} },
  }),
}));
vi.mock("@/lib/tournament/register", async (orig) => ({ ...(await orig<typeof import("@/lib/tournament/register")>()), registerOnline }));
vi.mock("@/lib/tournament/http", () => ({ clientAddress: () => ip, clientIp: () => ip, rateLimit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getClaims: async () => ({ data: null }) } }) }));
vi.mock("@/lib/supabase/public", () => ({ createPublicClient: () => ({}) }));
vi.mock("@/lib/turnstile", () => ({ turnstileSiteKey: () => null, verifyTurnstile }));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }));

const { POST } = await import("./route");

const send = (body = "f_cap=L%C3%A9a&f_rules=on") =>
  POST(
    new NextRequest("http://localhost/c/FAN2/inscription", { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded" } }),
    { params: Promise.resolve({ code: "FAN2" }) },
  );

describe("POST /c/CODE/inscription after the end", () => {
  beforeEach(() => {
    registerOnline.mockReset();
    rateLimit.mockClear();
    purgedAt = null;
  });

  it.each([
    ["finished", "Ce concours est terminé"],
    ["archived", "Lien clôturé"],
  ])("%s: 409 with the reason, no form, nothing registered", async (s, text) => {
    status = s;
    const res = await send();
    expect(res.status).toBe(409);
    const body = await res.text();
    expect(body).toContain(text);
    expect(body).not.toContain("<form");
    expect(registerOnline).not.toHaveBeenCalled();
    expect(rateLimit).not.toHaveBeenCalled();
  });

  it("purged (B3) while still published: 409, closed link, nothing registered", async () => {
    status = "published";
    purgedAt = "2026-10-01T03:23:00.000Z";
    const res = await send();
    expect(res.status).toBe(409);
    const body = await res.text();
    expect(body).toContain("Lien clôturé");
    expect(body).not.toContain("<form");
    expect(registerOnline).not.toHaveBeenCalled();
  });
});

/** Audit, finding 33: junk sends without a valid Turnstile token must not use up the tournament's hourly limit. */
describe("POST /c/CODE/inscription: Turnstile before the tournament limit", () => {
  // Same counting as the real limiter: allowed while the number of hits stays within max.
  const hits = new Map<string, number>();
  const form = "f_cap=L%C3%A9a&f_rules=on&coequipiers=on&cf-turnstile-response=";

  beforeEach(() => {
    status = "published";
    purgedAt = null;
    hits.clear();
    registerOnline.mockReset().mockResolvedValue({ ok: true, number: 7, status: "registered" });
    rateLimit.mockReset().mockImplementation(async (key, max) => {
      const n = (hits.get(key) ?? 0) + 1;
      hits.set(key, n);
      return n <= max;
    });
    verifyTurnstile.mockReset().mockImplementation(async (token) => token === "good");
  });

  it("300 sends without a valid token (300 devices) do not block a real registration", async () => {
    for (let i = 0; i < 300; i++) {
      ip = `10.0.${i >> 8}.${i & 255}`;
      const res = await send(`${form}bad`);
      expect(res.status).toBe(400);
    }
    expect(hits.get("reg:t:FAN2")).toBeUndefined();
    expect(registerOnline).not.toHaveBeenCalled();

    ip = "5.6.7.8";
    const res = await send(`${form}good`);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("/c/FAN2/inscription/ok?equipe=7");
    expect(registerOnline).toHaveBeenCalledTimes(1);
    expect(verifyTurnstile).toHaveBeenLastCalledWith("good", "5.6.7.8");
  });

  it("a send without a valid token still counts for its device: Turnstile is not called without end", async () => {
    ip = "9.9.9.9";
    for (let i = 0; i < 10; i++) expect((await send(`${form}bad`)).status).toBe(400);
    expect((await send(`${form}good`)).status).toBe(429);
    expect(verifyTurnstile).toHaveBeenCalledTimes(10);
    expect(registerOnline).not.toHaveBeenCalled();
  });

  it("the tournament limit still applies to verified sends", async () => {
    hits.set("reg:t:FAN2", 300);
    ip = "5.6.7.9";
    const res = await send(`${form}good`);
    expect(res.status).toBe(429);
    expect(registerOnline).not.toHaveBeenCalled();
  });
});
