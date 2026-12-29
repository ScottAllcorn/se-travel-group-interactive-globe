import { seedAccounts, userCount } from "@/lib/seed";

export const dynamic = "force-dynamic";

type SeedBody = {
  accounts?: Array<{
    username?: string;
    password?: string;
    role?: string;
    displayName?: string;
  }>;
};

export async function POST(request: Request): Promise<Response> {
  if ((await userCount()) > 0) {
    return Response.json(
      { error: "unavailable" },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }

  let body: SeedBody;
  try {
    body = (await request.json()) as SeedBody;
  } catch {
    return Response.json({ error: "invalid" }, { status: 400 });
  }

  const accounts = (body.accounts ?? [])
    .map((account) => ({
      username: String(account.username ?? "")
        .trim()
        .toLowerCase(),
      password: String(account.password ?? ""),
      role: account.role === "admin" ? ("admin" as const) : ("customer" as const),
      displayName: String(account.displayName ?? "").trim(),
    }))
    .filter(
      (account) =>
        account.username &&
        account.password.length >= 16 &&
        account.displayName,
    );

  const names = new Set(accounts.map((account) => account.username));
  if (!names.has("demo") || !names.has("scott") || !names.has("erien")) {
    return Response.json({ error: "invalid" }, { status: 400 });
  }

  await seedAccounts(accounts);
  return Response.json(
    { ok: true },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
