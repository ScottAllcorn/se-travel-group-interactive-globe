export async function flyToTrip(page) {
  await page.waitForSelector('[data-app-ready="true"]', { timeout: 30000 });
  await page.waitForFunction(() => Boolean(document.querySelector("canvas")?.globeSurface), null, {
    timeout: 20000,
  });
  const mode = await page.evaluate(
    () => document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode") || "",
  );
  if (mode === "trip") return;
  const cta = page.getByRole("button", { name: "Take Me On Vacation" });
  await cta.waitFor({ state: "visible", timeout: 20000 });
  await page.evaluate(() => {
    const canvas = document.querySelector("canvas");
    if (canvas) canvas.dataset.flyInComplete = "0";
  });
  await cta.click();
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector("canvas");
      const view = document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode");
      return canvas?.dataset.flyInComplete === "1" && view === "trip";
    },
    null,
    { timeout: 20000 },
  );
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".flag-pin-button").length >= 1 ||
      document.querySelectorAll(".flag-cluster").length >= 1,
    null,
    { timeout: 12000 },
  );
  await page.waitForTimeout(250);
}
