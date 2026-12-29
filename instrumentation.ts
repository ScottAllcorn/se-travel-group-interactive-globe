export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { seedBootstrapAccounts, seedFromLocalCredentialsFile } = await import(
    "./lib/seed"
  );
  try {
    const seeded = await seedBootstrapAccounts();
    if (!seeded) {
      await seedFromLocalCredentialsFile();
    }
  } catch {
    // Login stays closed until accounts exist.
  }
}
