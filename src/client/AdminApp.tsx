import { FormEvent, useEffect, useState } from "react";

type Customer = { id: string; display_name: string };
type UserRow = {
  id: string;
  username: string;
  role: "customer" | "admin";
  active: boolean;
  customer_name: string | null;
};

export function AdminApp({ username }: { username: string }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [oncePassword, setOncePassword] = useState<string | null>(null);
  const [generate, setGenerate] = useState(true);
  const [samplePresent, setSamplePresent] = useState(false);
  const [confirmSample, setConfirmSample] = useState(false);
  const [sampleNotice, setSampleNotice] = useState<string | null>(null);

  async function refresh() {
    const response = await fetch("/api/admin/users", { cache: "no-store" });
    if (response.status === 401) {
      window.location.href = "/login";
      return;
    }
    if (response.status === 403) {
      window.location.href = "/";
      return;
    }
    const data = (await response.json()) as {
      users: UserRow[];
      customers: Customer[];
    };
    setUsers(data.users);
    setCustomers(data.customers);
  }

  async function refreshSample() {
    const response = await fetch("/api/admin/sample-data", { cache: "no-store" });
    if (!response.ok) return;
    const data = (await response.json()) as { present: boolean };
    setSamplePresent(data.present);
  }

  useEffect(() => {
    void refresh();
    void refreshSample();
  }, []);

  async function post(body: Record<string, unknown>) {
    setError(null);
    const response = await fetch("/api/admin/users", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await response.json()) as {
      error?: string;
      generatedPassword?: string;
    };
    if (!response.ok) {
      setError(data.error ?? "The request could not be completed.");
      return;
    }
    if (data.generatedPassword) setOncePassword(data.generatedPassword);
    await refresh();
  }

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    await post({
      action: "create",
      username: String(form.get("username") ?? ""),
      displayName: String(form.get("displayName") ?? ""),
      customerId: String(form.get("customerId") ?? ""),
      password: generate ? "" : String(form.get("password") ?? ""),
      generatePassword: generate,
    });
    formEl.reset();
  }

  return (
    <div className="admin-shell">
      <header className="brand-banner">
        <picture>
          <source
            srcSet="/se-travel-group-page-banner-primary-left-dark-solid.svg"
            type="image/svg+xml"
          />
          <img
            src="/se-travel-group-page-banner-primary-left-dark-solid-2400x300.png"
            alt="SE Travel Group"
            width={2400}
            height={300}
          />
        </picture>
      </header>
      <main className="admin-main">
        <div className="admin-toolbar">
          <div>
            <h1>Customer Logins</h1>
            <p>Signed in as {username}</p>
          </div>
          <div className="row-actions">
            <a className="ghost-button" href="/">
              Globe
            </a>
            <form method="post" action="/api/auth/logout">
              <button className="ghost-button" type="submit">
                Sign Out
              </button>
            </form>
          </div>
        </div>

        {oncePassword ? (
          <p className="notice" role="status">
            New password shown once: <strong>{oncePassword}</strong>
          </p>
        ) : null}
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        {sampleNotice ? (
          <p className="notice" role="status">
            {sampleNotice}
          </p>
        ) : null}

        <section className="panel sample-panel">
          <h2>Sample Data</h2>
          <p>
            {samplePresent
              ? "Sample trip data is loaded for the demo customer."
              : "No sample trip data is loaded."}
          </p>
          {confirmSample ? (
            <div className="row-actions">
              <button
                className="gold-button sample-remove"
                type="button"
                onClick={() => {
                  void (async () => {
                    setError(null);
                    const response = await fetch("/api/admin/sample-data", {
                      method: "POST",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ action: "remove", confirm: true }),
                    });
                    const data = (await response.json()) as { error?: string };
                    if (!response.ok) {
                      setError(data.error ?? "Sample data could not be removed.");
                      return;
                    }
                    setConfirmSample(false);
                    setSamplePresent(false);
                    setSampleNotice("Sample data removed.");
                  })();
                }}
              >
                Confirm Remove Sample Data
              </button>
              <button
                className="ghost-button"
                type="button"
                onClick={() => setConfirmSample(false)}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              className="ghost-button"
              type="button"
              disabled={!samplePresent}
              onClick={() => {
                setSampleNotice(null);
                setConfirmSample(true);
              }}
            >
              Remove Sample Data
            </button>
          )}
        </section>

        <div className="admin-grid">
          <section className="panel">
            <h2>Add Login</h2>
            <form onSubmit={onCreate}>
              <div className="field">
                <label htmlFor="username">Username</label>
                <input id="username" name="username" required />
              </div>
              <div className="field">
                <label htmlFor="displayName">Display name</label>
                <input id="displayName" name="displayName" required />
              </div>
              <div className="field">
                <label htmlFor="customerId">Customer</label>
                <select id="customerId" name="customerId" defaultValue="">
                  <option value="">Create new customer</option>
                  {customers.map((customer) => (
                    <option key={customer.id} value={customer.id}>
                      {customer.display_name}
                    </option>
                  ))}
                </select>
              </div>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={generate}
                  onChange={(event) => setGenerate(event.target.checked)}
                />
                Auto-generate password
              </label>
              {!generate ? (
                <div className="field">
                  <label htmlFor="password">Initial password</label>
                  <input id="password" name="password" type="password" required />
                </div>
              ) : null}
              <button className="gold-button" type="submit">
                Add Login
              </button>
            </form>
          </section>

          <section className="panel">
            <h2>Logins</h2>
            <table>
              <thead>
                <tr>
                  <th>Username</th>
                  <th>Customer</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id}>
                    <td>{user.username}</td>
                    <td>{user.customer_name ?? "—"}</td>
                    <td>{user.role}</td>
                    <td>{user.active ? "Active" : "Inactive"}</td>
                    <td>
                      <div className="row-actions">
                        {user.role === "customer" ? (
                          <>
                            <button
                              className="ghost-button"
                              type="button"
                              onClick={() =>
                                void post({
                                  action: "reset",
                                  userId: user.id,
                                  generatePassword: true,
                                })
                              }
                            >
                              Reset
                            </button>
                            {user.active ? (
                              <button
                                className="ghost-button"
                                type="button"
                                onClick={() =>
                                  void post({
                                    action: "deactivate",
                                    userId: user.id,
                                  })
                                }
                              >
                                Deactivate
                              </button>
                            ) : null}
                            <button
                              className="ghost-button"
                              type="button"
                              onClick={() =>
                                void post({ action: "remove", userId: user.id })
                              }
                            >
                              Remove
                            </button>
                          </>
                        ) : (
                          <span>—</span>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      </main>
    </div>
  );
}
