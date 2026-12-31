export async function tripStops(page) {
  return page.evaluate(async () => {
    const payload = await fetch("/api/trips", { cache: "no-store" }).then((response) => response.json());
    return payload.trips?.[0]?.stops ?? [];
  });
}

export async function firstTripStop(page) {
  const stops = await tripStops(page);
  return stops[0] ?? null;
}

export async function projectTripStop(page, stop) {
  if (!stop) return null;
  return page.evaluate(({ lon, lat }) => {
    const canvas = document.querySelector("canvas");
    return canvas?.globeSurface?.project(lon, lat) ?? null;
  }, stop);
}
