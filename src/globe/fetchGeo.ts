const RETRY_DELAYS_MS = [200, 400, 800, 1600];

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchGeo(url: string): Promise<Response> {
  let lastError: unknown = null;
  let lastResponse: Response | null = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok || (response.status !== 404 && response.status < 500)) return response;
      lastResponse = response;
    } catch (error) {
      lastError = error;
    }
    if (attempt < RETRY_DELAYS_MS.length) await wait(RETRY_DELAYS_MS[attempt]);
  }
  if (lastResponse) return lastResponse;
  throw lastError instanceof Error ? lastError : new Error("Geo request failed.");
}
