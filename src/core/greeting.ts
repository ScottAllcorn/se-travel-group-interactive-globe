export const GREETING_TAGLINE = "the world is yours ...";

export function greetingPeriod(date: Date): "Morning" | "Afternoon" | "Evening" {
  const hour = date.getHours();
  if (hour < 12) return "Morning";
  if (hour < 17) return "Afternoon";
  return "Evening";
}

export function greetingFor(date: Date, displayName: string): { line1: string; line2: string } {
  const name = displayName.trim() || "Guest";
  return {
    line1: `Good ${greetingPeriod(date)}, ${name}`,
    line2: GREETING_TAGLINE,
  };
}

export function capitalisedUsername(username: string | null | undefined): string {
  const value = username?.trim() ?? "";
  if (!value) return "";
  return value.charAt(0).toUpperCase() + value.slice(1).toLowerCase();
}

/** Greeting name comes only from the signed-in account, never a previewed customer. */
export function signedInGreetingName(account: {
  role?: string | null;
  username?: string | null;
  displayName?: string | null;
  customerName?: string | null;
}): string {
  if (account.role === "customer") {
    return account.customerName?.trim() || account.displayName?.trim() || "";
  }
  return account.displayName?.trim() || capitalisedUsername(account.username);
}

/** Milliseconds until the next greeting boundary in the viewer's local time. */
export function msUntilGreetingChange(date: Date): number {
  const next = new Date(date.getTime());
  const minutes = date.getHours() * 60 + date.getMinutes();
  if (minutes < 12 * 60) next.setHours(12, 0, 0, 0);
  else if (minutes < 17 * 60) next.setHours(17, 0, 0, 0);
  else {
    next.setDate(next.getDate() + 1);
    next.setHours(0, 0, 0, 0);
  }
  return Math.max(250, next.getTime() - date.getTime());
}
