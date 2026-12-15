import { execFileSync } from "node:child_process";
import { expect, test, type APIRequestContext } from "@playwright/test";

const SUPABASE = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
const SECRET = process.env.SUPABASE_SECRET_KEY ?? "";

/** A tournament open to online registration (other test files may have started GP3M). */
async function openTournament(request: APIRequestContext): Promise<string> {
  const html = await (await request.get("/concours?places=1")).text();
  const code = /href="\/c\/([2-9A-HJKMNP-Z]{4,6})\/inscription"/.exec(html)?.[1];
  expect(code, "an open tournament in the catalog").toBeTruthy();
  return code!;
}

/**
 * Phase 4 — a player registers to a tournament from the catalog: card →
 * details → registration form (works without JavaScript) → confirmation
 * with a calendar file; the team then appears in the public list.
 */

test.describe("catalog and registration", () => {
  test("register a team from the catalog", async ({ page }) => {
    test.setTimeout(120_000);
    const last = `Essai${Date.now().toString(36)}`;
    const code = await openTournament(page.request);
    await page.goto("/concours?places=1");
    await page.locator(`a[href="/concours/${code}"]`).first().click();
    await page.waitForURL(`**/concours/${code}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    await page.getByRole("link", { name: /S'inscrire/ }).first().click();
    await page.waitForURL(`**/c/${code}/inscription`);
    // The first open tournament may be a doublette or a triplette (depends on
    // the date): fill every player the form requires.
    const firstNames = ["Léa", "Paul", "Rémi", "Inès"];
    const required = await page.locator('input[name$="_prenom"][required]').count();
    expect(required).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < required; i++) {
      await page.locator(`input[name="p${i}_prenom"]`).fill(firstNames[i]!);
      await page.locator(`input[name="p${i}_nom"]`).fill(last);
    }
    await page.locator('input[name="cap_nom"]').fill(`Léa ${last}`);
    await page.locator('input[name="cap_tel"]').fill("06 12 34 56 78");
    await page.locator('input[name="reglement"]').check();
    await page.locator('input[name="coequipiers"]').check();
    await page.getByRole("button", { name: /Inscrire mon équipe/ }).click();

    await page.waitForURL(/\/inscription\/ok\?equipe=\d+/);
    await expect(page.getByText(/Équipe n° \d+ inscrite/)).toBeVisible();
    const number = Number(new URL(page.url()).searchParams.get("equipe"));

    // Calendar file.
    const ics = await page.request.get(`/c/${code}/calendrier.ics`);
    expect(ics.headers()["content-type"]).toContain("text/calendar");
    const icsText = await ics.text();
    expect(icsText).toContain("BEGIN:VEVENT");
    expect(icsText).not.toContain("DTEND");

    // The public page finds the team (names shown as initials by default).
    await page.goto(`/c/${code}?equipe=${number}`);
    await expect(page.locator("#team-title")).toContainText(
      `Équipe ${number} · ${firstNames.slice(0, required).map((f) => `${f[0]}. E.`).join(" / ")}`,
    );
  });

  test("the registration form works without JavaScript and reports errors", async ({ browser, request }) => {
    const code = await openTournament(request);
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(`/c/${code}/inscription`);
    await page.locator('input[name="p0_prenom"]').fill("Zoé");
    await page.getByRole("button", { name: /Inscrire mon équipe/ }).click();
    await expect(page.getByText("Vérifiez les champs signalés.")).toBeVisible();
    await expect(page.locator('input[name="p0_prenom"]')).toHaveValue("Zoé");
    await context.close();
  });

  test("the server refuses a team registration when teammates are not confirmed as informed", async ({ request, baseURL }) => {
    const code = await openTournament(request);
    const form = await (await request.get(`/c/${code}/inscription`)).text();
    expect(form).toContain('name="coequipiers"');
    expect(form).toContain('href="/legal/confidentialite"');
    expect(form).toContain('href="/legal/mentions-legales"');
    const res = await request.post(`/c/${code}/inscription`, {
      headers: { Origin: baseURL ?? "http://localhost:3000" },
      form: { p0_prenom: "Zoé", p0_nom: "Test", p1_prenom: "Max", p1_nom: "Test", cap_nom: "Zoé Test", cap_tel: "06 12 34 56 78", reglement: "on" },
    });
    expect(res.status()).toBe(422);
    expect(await res.text()).toContain("Cochez la case pour confirmer que vos coéquipiers sont informés.");
  });

  test("the same form sent twice (double click) registers one team and gives the same confirmation", async ({ request, baseURL }) => {
    const code = await openTournament(request);
    const html = await (await request.get(`/c/${code}/inscription`)).text();
    const token = /name="jeton" value="([A-Za-z0-9_-]+)"/.exec(html)?.[1];
    expect(token, "hidden form token").toBeTruthy();
    const required = (html.match(/name="p\d+_prenom"[^>]*required/g) ?? []).length;
    const last = `Double${Date.now().toString(36)}`;
    const form: Record<string, string> = { cap_nom: `Léa ${last}`, cap_tel: "06 12 34 56 78", reglement: "on", coequipiers: "on", jeton: token! };
    for (let i = 0; i < required; i++) Object.assign(form, { [`p${i}_prenom`]: "Léa", [`p${i}_nom`]: last });
    const post = () =>
      request.post(`/c/${code}/inscription`, { headers: { Origin: baseURL ?? "http://localhost:3000" }, form, maxRedirects: 0 });
    const [one, two] = await Promise.all([post(), post()]);
    const three = await post();
    for (const res of [one, two, three]) expect(res.status()).toBe(303);
    const location = one.headers().location;
    expect(location).toMatch(/\/inscription\/ok\?equipe=\d+$/);
    expect(two.headers().location).toBe(location);
    expect(three.headers().location).toBe(location);
    // One team, one contact row (read with the service key from apps/web/.env.local).
    const headers = { apikey: SECRET, authorization: `Bearer ${SECRET}` };
    const regs = await request.get(`${SUPABASE}/rest/v1/registrations?captain_name=eq.${encodeURIComponent(`Léa ${last}`)}&select=team_id`, { headers });
    expect(regs.ok()).toBe(true);
    const rows = (await regs.json()) as { team_id: string }[];
    expect(rows).toHaveLength(1);
    const players = await request.get(`${SUPABASE}/rest/v1/players?last_name=eq.${last}&select=team_id`, { headers });
    const teamIds = new Set(((await players.json()) as { team_id: string }[]).map((p) => p.team_id));
    expect([...teamIds]).toEqual([rows[0]!.team_id]);
  });

  test("contacts not saved: no team stays, the player reads « réessayez », the same form sent again registers", async ({ request, baseURL }) => {
    // Local database only (same access as `pnpm test:db`): a temporary trigger makes
    // register_team_private fail for this test's captain alone (audit, finding 36).
    const sql = (q: string) =>
      execFileSync("psql", ["-h", "127.0.0.1", "-p", "54322", "-U", "postgres", "-d", "postgres", "-q", "-v", "ON_ERROR_STOP=1", "-c", q], {
        env: { ...process.env, PGPASSWORD: "postgres" },
        stdio: ["ignore", "pipe", "pipe"],
      });
    const last = `Panne${Date.now().toString(36)}`;
    // Two sends from 127.0.0.1: start from an empty per-device counter (10 sends / 10 min).
    sql("delete from public.rate_limits where key like 'reg:ip:%'");
    sql(`create or replace function public.e2e_fail_registration() returns trigger language plpgsql as $$
      begin if new.captain_name like 'Léa Panne%' then raise exception 'e2e: base indisponible'; end if; return new; end $$;
      drop trigger if exists e2e_fail_registration on public.registrations;
      create trigger e2e_fail_registration before update on public.registrations for each row execute function public.e2e_fail_registration();`);
    const cleanup = () =>
      sql("drop trigger if exists e2e_fail_registration on public.registrations; drop function if exists public.e2e_fail_registration();");
    try {
      const code = await openTournament(request);
      const html = await (await request.get(`/c/${code}/inscription`)).text();
      const token = /name="jeton" value="([A-Za-z0-9_-]+)"/.exec(html)?.[1];
      const required = (html.match(/name="p\d+_prenom"[^>]*required/g) ?? []).length;
      const form: Record<string, string> = { cap_nom: `Léa ${last}`, cap_tel: "06 12 34 56 78", reglement: "on", coequipiers: "on", jeton: token! };
      for (let i = 0; i < required; i++) Object.assign(form, { [`p${i}_prenom`]: "Léa", [`p${i}_nom`]: last });
      const post = () =>
        request.post(`/c/${code}/inscription`, { headers: { Origin: baseURL ?? "http://localhost:3000" }, form, maxRedirects: 0 });
      const headers = { apikey: SECRET, authorization: `Bearer ${SECRET}` };
      const teamsOf = async () =>
        new Set(((await (await request.get(`${SUPABASE}/rest/v1/players?last_name=eq.${last}&select=team_id`, { headers })).json()) as { team_id: string }[]).map((p) => p.team_id));

      const failed = await post();
      expect(failed.status()).toBe(503);
      expect(await failed.text()).toContain("réessayez");
      expect((await teamsOf()).size).toBe(0);

      cleanup();
      const again = await post();
      expect(again.status()).toBe(303);
      expect(again.headers().location).toMatch(/\/inscription\/ok\?equipe=\d+$/);
      const regs = await request.get(`${SUPABASE}/rest/v1/registrations?captain_name=eq.${encodeURIComponent(`Léa ${last}`)}&select=team_id,captain_phone`, { headers });
      const rows = (await regs.json()) as { team_id: string; captain_phone: string }[];
      expect(rows).toHaveLength(1);
      expect(rows[0]!.captain_phone).toBe("06 12 34 56 78");
      expect([...(await teamsOf())]).toEqual([rows[0]!.team_id]);
    } finally {
      cleanup();
    }
  });

  test("catalog filters work from the URL", async ({ page }) => {
    const code = await openTournament(page.request);
    await page.goto("/concours?places=1");
    await expect(page.locator(`a[href="/concours/${code}"]`).first()).toBeVisible();
    // Finished tournaments never show; nothing matches a sport filter on another sport only.
    await page.goto("/concours?quand=aujourdhui&places=1");
    await expect(page.locator(`a[href="/concours/${code}"]`)).toHaveCount(0);
  });
});
