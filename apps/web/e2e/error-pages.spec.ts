import { expect, test } from "@playwright/test";

/**
 * Task 19 — French error pages: an unknown address answers a real 404 with
 * a French page and the two ways out (home, find my draw). The /c/... terrain
 * pages keep their own light HTML 404.
 */

test("unknown address: 404 status, French page, links to home and draw", async ({ page }) => {
  const res = await page.goto("/nexistepas");
  expect(res?.status()).toBe(404);
  await expect(page).toHaveTitle(/Page introuvable/);
  await expect(page.getByRole("heading", { level: 1, name: "Cette page n'existe pas" })).toBeVisible();
  await expect(page.getByText(/could not be found/i)).toHaveCount(0);
  const home = page.getByRole("link", { name: "Accueil" });
  await expect(home).toHaveAttribute("href", "/");
  await expect(page.getByRole("link", { name: "Retrouver mon tirage" })).toHaveAttribute("href", "/tirage");
  await home.click();
  await page.waitForURL((url) => url.pathname === "/");
});

test("raw HTTP 404 is French too (curl, no JavaScript)", async ({ request }) => {
  const res = await request.get("/une/adresse/inconnue");
  expect(res.status()).toBe(404);
  const html = await res.text();
  expect(html).toContain("Cette page n&#x27;existe pas");
  expect(html).toContain('href="/"');
  expect(html).not.toMatch(/This page could not be found/);
});

test("terrain pages keep their own 404", async ({ request }) => {
  const res = await request.get("/c/ZZZZ");
  expect(res.status()).toBe(404);
  expect(await res.text()).not.toContain("Cette page n&#x27;existe pas");
});
