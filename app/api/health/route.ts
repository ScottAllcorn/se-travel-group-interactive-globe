import { existingLoginNames } from "@/lib/seed";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const names = await existingLoginNames();
  return Response.json(
    {
      ok: true,
      logins: {
        demo: names.includes("demo"),
        scott: names.includes("scott"),
        erien: names.includes("erien"),
      },
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
