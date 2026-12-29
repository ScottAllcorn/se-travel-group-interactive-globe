export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { seedFromLocalCredentialsFile } = await import("./lib/seed");
  try {
    await seedFromLocalCredentialsFile();
  } catch {
    // Local seed is best-effort; login stays closed until accounts exist.
  }
}
