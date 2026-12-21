import { expect, test } from "@playwright/test";

test("La Recherche GlobeLink gratuite reste lisible et distincte de GlobeLink+", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/ai-trip");
  await expect(page.getByText("Recherche GlobeLink · Gratuit").first()).toBeVisible();
  await expect(page.getByText(/pas une intelligence artificielle/)).toBeVisible();
  await expect(page.getByRole("link", { name: /Découvrir GlobeLink\+/ })).toBeVisible();
  expect(errors).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
});

test("GlobeLink+ reste clairement présenté comme planificateur premium", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/ai-pro");
  await expect(page.getByText("GlobeLink+").first()).toBeVisible();
  await expect(page.getByText(/vrai planificateur de voyage/i)).toBeVisible();
  await expect(page.getByText(/Carnet GlobeLink/).first()).toBeVisible();
  expect(errors).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflow).toBe(false);
});
