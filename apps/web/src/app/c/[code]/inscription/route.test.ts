import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireSport } from "@orgasport/sports";

/** Lot 2, T5: a registration sent to a finished or closed tournament is refused with a clear message (no 500). */

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
let status = "finished";
let purgedAt: string | null = null;
const registerOnline = vi.fn();
const findRegistration = vi.fn<(tournamentId: string, opId: string) => Promise<{ teamId: string; number: number; status: string } | null>>(async () => null);
const rateLimit = vi.fn<(key: string, max: number, windowSeconds: number) => Promise<boolean>>(async () => true);
const verifyTurnstile = vi.fn<(token: string | null, ip?: string | null) => Promise<boolean>>(async () => true);
let ip = "1.2.3.4";
vi.mock("@/lib/tournament/load", () => ({
  loadTournament: async () => ({
    meta: {
      id: "t1", short_code: "FAN2", name: "Concours fini", status, starts_at: new Date(Date.now() + 30 * 86_400_000).toISOString(), registration_mode: "online",
      registration_closes_at: null, max_teams: null, waitlist_enabled: false, team_format: "doublette", eligibility: "open",
      category: "all", config: {}, name_display: "full", fee_cents: 0, fee_per: "team", club: null, rules_pdf_path: null, purged_at: purgedAt,
    },
    sport: requireSport("petanque"),
    state: { teams: {} },
  }),
}));
vi.mock("@/lib/tournament/register", async (orig) => ({
  ...(await orig<typeof import("@/lib/tournament/register")>()),
  registerOnline,
  findRegistration,
}));
vi.mock("@/lib/tournament/http", () => ({ clientAddress: () => ip, clientIp: () => ip, rateLimit }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getClaims: async () => ({ data: null }) } }) }));
vi.mock("@/lib/supabase/public", () => ({ createPublicClient: () => ({}) }));
vi.mock("@/lib/turnstile", () => ({ turnstileSiteKey: () => null, verifyTurnstile }));
vi.mock("@/lib/email", () => ({ sendEmail: vi.fn() }));

const { GET, POST } = await import("./route");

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

/** Audit, finding 35: a double click on « S'inscrire » sends the same form twice. */
describe("POST /c/CODE/inscription: the same form sent twice", () => {
  const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWx12";
  const form = `p0_prenom=L%C3%A9a&p0_nom=Martin&p1_prenom=Paul&p1_nom=Martin&cap_nom=L%C3%A9a&cap_tel=0612345678&reglement=on&coequipiers=on&jeton=${TOKEN}`;
  const registered = new Map<string, { teamId: string; number: number; status: string }>();

  beforeEach(() => {
    status = "published";
    purgedAt = null;
    ip = "7.7.7.7";
    registered.clear();
    rateLimit.mockReset().mockResolvedValue(true);
    // Turnstile accepts a token only once, like the real service.
    const used = new Set<string | null>();
    verifyTurnstile.mockReset().mockImplementation(async (token) => !used.has(token) && (used.add(token), true));
    findRegistration.mockReset().mockImplementation(async (_t, op) => registered.get(op) ?? null);
    registerOnline.mockReset().mockImplementation(async (_code, _input, opts: { formToken: string }) => {
      const { registrationOpId } = await import("@/lib/tournament/register");
      registered.set(registrationOpId("t1", opts.formToken), { teamId: "x", number: 12, status: "registered" });
      return { ok: true, number: 12, status: "registered", duplicate: false };
    });
  });

  it("the form carries a hidden random token", async () => {
    const html = await (await GET(new NextRequest("http://localhost/c/FAN2/inscription"), { params: Promise.resolve({ code: "FAN2" }) })).text();
    const token = /name="jeton" value="([A-Za-z0-9_-]+)"/.exec(html)?.[1];
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const again = await (await GET(new NextRequest("http://localhost/c/FAN2/inscription"), { params: Promise.resolve({ code: "FAN2" }) })).text();
    expect(again).not.toContain(token);
  });

  it("two identical sends give one registration and the same confirmation, without Turnstile refusing the second", async () => {
    const one = await send(`${form}&cf-turnstile-response=t1`);
    const two = await send(`${form}&cf-turnstile-response=t1`);
    expect(one.status).toBe(303);
    expect(two.status).toBe(303);
    expect(two.headers.get("location")).toBe(one.headers.get("location"));
    expect(one.headers.get("location")).toContain("/c/FAN2/inscription/ok?equipe=12");
    expect(registerOnline).toHaveBeenCalledTimes(1);
    expect(registerOnline.mock.calls[0]![2]).toMatchObject({ formToken: TOKEN });
    // Same device cookie on both answers: the device keeps the right to manage its registration.
    const cookie = (r: Response) => r.headers.getSetCookie().find((c) => c.startsWith("os_reg_FAN2="));
    expect(cookie(one)).toBeTruthy();
    expect(cookie(two)).toBe(cookie(one));
  });

  it("the form shown again after a validation error keeps the same token", async () => {
    const res = await send(`p0_prenom=Z&reglement=on&jeton=${TOKEN}`);
    expect(res.status).toBe(422);
    expect(await res.text()).toContain(`name="jeton" value="${TOKEN}"`);
    expect(registerOnline).not.toHaveBeenCalled();
  });

  it("a send without a token (old form) still registers, with a new token", async () => {
    const res = await send(form.replace(`&jeton=${TOKEN}`, "") + "&cf-turnstile-response=t2");
    expect(res.status).toBe(303);
    expect(findRegistration).not.toHaveBeenCalled();
    expect((registerOnline.mock.calls[0]![2] as { formToken: string }).formToken).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
});
