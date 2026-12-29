export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { seedFromSecrets, seedFromLocalCredentialsFile } = await import(
    "./lib/seed"
  );
  try {
    await seedFromSecrets();
    await seedFromLocalCredentialsFile();
  } catch {
    // Login stays closed until accounts exist.
  }
}
