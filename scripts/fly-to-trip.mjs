export async function flyToTrip(page) {
  const mode = await page.evaluate(
    () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") || "",
  );
  if (mode === "trip") return;
  const cta = page.getByRole("button", { name: "Take Me On Vacation" });
  if (await cta.isVisible().catch(() => false)) {
    await cta.click();
  } else {
    await page.evaluate(() => document.querySelector("canvas")?.globeSurface?.flyToTrip());
  }
  await page.waitForFunction(
    () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") === "trip",
    null,
    { timeout: 8000 },
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".flag-pin-button").length >= 1 ||
      document.querySelectorAll(".flag-cluster").length >= 1,
    null,
    { timeout: 8000 },
  );
  await page.waitForTimeout(250);
}
