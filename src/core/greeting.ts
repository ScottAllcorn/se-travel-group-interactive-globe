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
