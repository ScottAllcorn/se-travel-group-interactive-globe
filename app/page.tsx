import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { GlobeApp } from "./GlobeApp";
import { getSessionUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const cookieStore = await cookies();
  const token = cookieStore.get("stg_session")?.value;
  if (!token) redirect("/login");

  const request = new Request("http://local/", {
    headers: { cookie: `stg_session=${token}` },
  });
  const user = await getSessionUser(request);
  if (!user) redirect("/login");

  return <GlobeApp username={user.username} role={user.role} />;
}
