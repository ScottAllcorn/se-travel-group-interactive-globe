import { capitalisedUsername } from "./greeting";
import { generatePassword, hashPassword } from "./passwords";
import type { SqlDb } from "./sql";

function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function listAdminUsers(db: SqlDb): Promise<Response> {
  const users = await db.all(
    `select u.id, u.username, u.role, u.active, u.created_at, u.customer_id,
            c.display_name as customer_name
       from users u
       left join customers c on c.id = u.customer_id
      order by u.created_at asc`,
  );
  const customers = await db.all(
    "select id, display_name from customers order by display_name asc",
  );
  return json({
    users: users.map((row) => {
      const user = row as {
        id: string;
        username: string;
        role: string;
        active: number | boolean;
        created_at: string;
        customer_id: string | null;
        customer_name: string | null;
      };
      return { ...user, active: Boolean(user.active) };
    }),
    customers,
  });
}

export async function mutateAdminUsers(
  db: SqlDb,
  request: Request,
): Promise<Response> {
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
    const displayName =
      String(body.displayName ?? "").trim() || capitalisedUsername(username);
    if (!username) {
      return json({ error: "Username is required." }, 400);
    }
    const existing = await db.all(
      "select id from users where lower(username) = ?",
      [username],
    );
    if (existing[0]) {
      return json({ error: "That username is already in use." }, 409);
    }

    let customerId = String(body.customerId ?? "").trim();
    if (customerId) {
      const found = await db.all("select id from customers where id = ?", [
        customerId,
      ]);
      if (!found[0]) {
        return json({ error: "Customer was not found." }, 400);
      }
    } else {
      customerId = crypto.randomUUID();
      await db.run("insert into customers (id, display_name) values (?, ?)", [
        customerId,
        displayName,
      ]);
    }

    const generated =
      Boolean(body.generatePassword) || !String(body.password ?? "");
    const password = generated
      ? generatePassword(20)
      : String(body.password ?? "");
    if (password.length < 12) {
      return json({ error: "Password must be at least 12 characters." }, 400);
    }

    const userId = crypto.randomUUID();
    await db.run(
      `insert into users (id, username, password_hash, role, customer_id, active, display_name)
       values (?, ?, ?, 'customer', ?, 1, ?)`,
      [userId, username, await hashPassword(password), customerId, displayName],
    );

    return json({
      ok: true,
      userId,
      username,
      generatedPassword: generated ? password : undefined,
    });
  }

  const userId = String(body.userId ?? "");
  if (!userId) {
    return json({ error: "Login is required." }, 400);
  }

  const target = await db.all<{ id: string; role: string; username: string }>(
    "select id, role, username from users where id = ?",
    [userId],
  );
  if (!target[0]) {
    return json({ error: "Login was not found." }, 404);
  }

  if (action === "deactivate") {
    if (target[0].role === "admin") {
      return json({ error: "Admin logins cannot be changed here." }, 400);
    }
    await db.run("update users set active = 0 where id = ?", [userId]);
    await db.run("delete from sessions where user_id = ?", [userId]);
    return json({ ok: true });
  }

  if (action === "remove") {
    if (target[0].role === "admin") {
      return json({ error: "Admin logins cannot be removed here." }, 400);
    }
    await db.run("delete from sessions where user_id = ?", [userId]);
    await db.run("delete from users where id = ?", [userId]);
    return json({ ok: true });
  }

  if (action === "reset") {
    if (target[0].role === "admin") {
      return json({ error: "Admin logins cannot be changed here." }, 400);
    }
    const generated =
      Boolean(body.generatePassword) || !String(body.password ?? "");
    const password = generated
      ? generatePassword(20)
      : String(body.password ?? "");
    if (password.length < 12) {
      return json({ error: "Password must be at least 12 characters." }, 400);
    }
    await db.run(
      "update users set password_hash = ?, active = 1 where id = ?",
      [await hashPassword(password), userId],
    );
    await db.run("delete from sessions where user_id = ?", [userId]);
    return json({
      ok: true,
      generatedPassword: generated ? password : undefined,
    });
  }

  return json({ error: "Unknown action." }, 400);
}
