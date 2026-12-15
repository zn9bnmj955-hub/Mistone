import { execFileSync } from "node:child_process";
import { expect, test, type Page } from "@playwright/test";

/**
 * TODO 15 — one registration status everywhere. A published tournament whose
 * date has passed (no closing time set, the worst case) must never read
 * « Inscriptions ouvertes »: not in the home feed, not in the catalog, not on
 * the club page; and every card agrees with its details page.
 */

const sql = (q: string) =>
  execFileSync("psql", ["-h", "127.0.0.1", "-p", "54322", "-U", "postgres", "-d", "postgres", "-At", "-q", "-v", "ON_ERROR_STOP=1", "-c", q], {
    env: { ...process.env, PGPASSWORD: "postgres" },
    stdio: ["ignore", "pipe", "pipe"],
  })
    .toString()
    .trim();

/** The card titled `name`. */
function cardOf(page: Page, name: string) {
  return page.locator("article").filter({ has: page.getByRole("heading", { name }) }).first();
}

test.describe("registration status shown the same way everywhere", () => {
  const name = `Concours passé ${Date.now().toString(36)}`;
  let code = "";
  let clubSlug = "";

  test.beforeAll(() => {
    // Copy of GP3M (published, open to online registration) that started 3 hours ago.
    const row = sql(`insert into public.tournaments (club_id, sport_slug, name, status, starts_at, registration_closes_at, registration_mode, max_teams, city, lat, lng, team_format)
      select club_id, sport_slug, '${name}', 'published', now() - interval '3 hours', null, 'both', 64, city, lat, lng, team_format
      from public.tournaments where short_code = 'GP3M'
      returning short_code, (select slug from public.clubs c where c.id = club_id)`);
    [code, clubSlug] = row.split("|") as [string, string];
    expect(code).toMatch(/^[2-9A-HJKMNP-Z]{4}$/);
  });

  test.afterAll(() => {
    if (code) sql(`delete from public.tournaments where short_code = '${code}'`);
  });

  test("a past tournament reads « Inscriptions closes » in the feed, the catalog and the club page", async ({ page }) => {
    test.setTimeout(120_000);
    // Public lists are cached for a minute at most: reload until the new tournament shows.
    for (const path of ["/accueil", "/concours", `/clubs/${clubSlug}`]) {
      await expect(async () => {
        await page.goto(path);
        await expect(page.getByRole("heading", { name })).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 90_000 });
      const card = cardOf(page, name);
      await expect(card, path).toContainText("Inscriptions closes");
      await expect(card, path).not.toContainText("Inscriptions ouvertes");
      // No « S'inscrire » shortcut on that card either.
      await expect(page.locator(`a[href="/c/${code}/inscription"]`), path).toHaveCount(0);
    }
    // The details page says the same.
    await page.goto(`/concours/${code}`);
    await expect(page.getByText("Inscriptions closes").first()).toBeVisible();
  });

  test("no card of the feed or the catalog says « ouvertes » for a tournament already started", async ({ page }) => {
    for (const path of ["/accueil", "/concours"]) {
      await page.goto(path);
      await expect(page.locator("article").first()).toBeVisible();
      const now = Date.now();
      // Each card carries its date in the details link target: compare with the database.
      const codes = await page.locator('article a[href^="/concours/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href")!.split("/").pop()!));
      const started = new Set(
        sql(`select short_code from public.tournaments where short_code in (${codes.map((c) => `'${c}'`).join(",") || "''"}) and starts_at <= to_timestamp(${now / 1000})`)
          .split("\n")
          .filter(Boolean),
      );
      for (const c of started) {
        const card = page.locator("article").filter({ has: page.locator(`a[href="/concours/${c}"]`) }).first();
        await expect(card, `${path} ${c}`).not.toContainText("Inscriptions ouvertes");
      }
    }
  });
});
