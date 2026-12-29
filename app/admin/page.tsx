import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { AdminApp } from "./AdminApp";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get("stg_session")?.value;
  if (!token) redirect("/login");

  const request = new Request("http://local/", {
    headers: { cookie: `stg_session=${token}` },
  });
  const user = await getSessionUser(request);
  if (!user) redirect("/login");
  if (user.role !== "admin") redirect("/");

  return <AdminApp username={user.username} />;
}
