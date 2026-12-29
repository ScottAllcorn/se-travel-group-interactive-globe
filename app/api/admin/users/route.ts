import { randomUUID } from "node:crypto";
import { getSessionUser } from "@/lib/auth";
import { sql } from "@/lib/db";
import { generatePassword, hashPassword } from "@/lib/passwords";

export const dynamic = "force-dynamic";

async function requireAdminApi(request: Request) {
  const user = await getSessionUser(request);
  if (!user) {
    return {
      error: Response.json(
        { error: "unauthorized" },
        { status: 401, headers: { "Cache-Control": "private, no-store" } },
      ),
    };
  }
  if (user.role !== "admin") {
    return {
      error: Response.json(
        { error: "forbidden" },
        { status: 403, headers: { "Cache-Control": "private, no-store" } },
      ),
    };
  }
  return { user };
}

export async function GET(request: Request): Promise<Response> {
  const auth = await requireAdminApi(request);
  if ("error" in auth && auth.error) return auth.error;

  const users = await sql(
    `select u.id, u.username, u.role, u.active, u.created_at, u.customer_id,
            c.display_name as customer_name
       from users u
       left join customers c on c.id = u.customer_id
      order by u.created_at asc`,
  );
  const customers = await sql(
    "select id, display_name from customers order by display_name asc",
  );
  return Response.json(
    { users, customers },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function POST(request: Request): Promise<Response> {
  const auth = await requireAdminApi(request);
  if ("error" in auth && auth.error) return auth.error;

  const body = (await request.json()) as {
    action?: string;
    username?: string;
    displayName?: string;
    customerId?: string;
    password?: string;
    generatePassword?: boolean;
    userId?: string;
  };

  const action = body.action ?? "create";

  if (action === "create") {
    const username = String(body.username ?? "")
      .trim()
      .toLowerCase();
    const displayName = String(body.displayName ?? "").trim();
    if (!username || !displayName) {
      return Response.json({ error: "Username and display name are required." }, { status: 400 });
    }
    const existing = await sql("select id from users where lower(username) = $1", [
      username,
    ]);
    if (existing[0]) {
      return Response.json({ error: "That username is already in use." }, { status: 409 });
    }

    let customerId = String(body.customerId ?? "").trim();
    if (customerId) {
      const found = await sql("select id from customers where id = $1", [customerId]);
      if (!found[0]) {
        return Response.json({ error: "Customer was not found." }, { status: 400 });
      }
    } else {
      customerId = randomUUID();
      await sql("insert into customers (id, display_name) values ($1, $2)", [
        customerId,
        displayName,
      ]);
    }

    const generated = Boolean(body.generatePassword) || !String(body.password ?? "");
    const password = generated
      ? generatePassword(20)
      : String(body.password ?? "");
    if (password.length < 12) {
      return Response.json(
        { error: "Password must be at least 12 characters." },
        { status: 400 },
      );
    }

    const userId = randomUUID();
    await sql(
      `insert into users (id, username, password_hash, role, customer_id, active)
       values ($1, $2, $3, 'customer', $4, true)`,
      [userId, username, await hashPassword(password), customerId],
    );

    return Response.json(
      {
        ok: true,
        userId,
        username,
        generatedPassword: generated ? password : undefined,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  const userId = String(body.userId ?? "");
  if (!userId) {
    return Response.json({ error: "Login is required." }, { status: 400 });
  }

  const target = await sql<{ id: string; role: string; username: string }>(
    "select id, role, username from users where id = $1",
    [userId],
  );
  if (!target[0]) {
    return Response.json({ error: "Login was not found." }, { status: 404 });
  }

  if (action === "deactivate") {
    if (target[0].role === "admin") {
      return Response.json({ error: "Admin logins cannot be changed here." }, { status: 400 });
    }
    await sql("update users set active = false where id = $1", [userId]);
    await sql("delete from sessions where user_id = $1", [userId]);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  }

  if (action === "remove") {
    if (target[0].role === "admin") {
      return Response.json({ error: "Admin logins cannot be removed here." }, { status: 400 });
    }
    await sql("delete from sessions where user_id = $1", [userId]);
    await sql("delete from users where id = $1", [userId]);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "private, no-store" } });
  }

  if (action === "reset") {
    if (target[0].role === "admin") {
      return Response.json({ error: "Admin logins cannot be changed here." }, { status: 400 });
    }
    const generated = Boolean(body.generatePassword) || !String(body.password ?? "");
    const password = generated
      ? generatePassword(20)
      : String(body.password ?? "");
    if (password.length < 12) {
      return Response.json(
        { error: "Password must be at least 12 characters." },
        { status: 400 },
      );
    }
    await sql("update users set password_hash = $1, active = true where id = $2", [
      await hashPassword(password),
      userId,
    ]);
    await sql("delete from sessions where user_id = $1", [userId]);
    return Response.json(
      {
        ok: true,
        generatedPassword: generated ? password : undefined,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  }

  return Response.json({ error: "Unknown action." }, { status: 400 });
}
