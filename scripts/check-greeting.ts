import {
  GREETING_TAGLINE,
  capitalisedUsername,
  greetingFor,
  msUntilGreetingChange,
  signedInGreetingName,
} from "../src/core/greeting.ts";

function at(hours: number, minutes: number): Date {
  return new Date(2026, 5, 15, hours, minutes, 0, 0);
}

const cases: { hours: number; minutes: number; expected: string }[] = [
  { hours: 11, minutes: 59, expected: "Good Morning, Scott" },
  { hours: 12, minutes: 0, expected: "Good Afternoon, Scott" },
  { hours: 16, minutes: 59, expected: "Good Afternoon, Scott" },
  { hours: 17, minutes: 0, expected: "Good Evening, Scott" },
];

let failed = false;
for (const entry of cases) {
  const actual = greetingFor(at(entry.hours, entry.minutes), "Scott");
  const stamp = `${String(entry.hours).padStart(2, "0")}:${String(entry.minutes).padStart(2, "0")}`;
  console.log(`${stamp}: ${actual.line1} / ${actual.line2}`);
  if (actual.line1 !== entry.expected) {
    console.error(`${stamp}: expected ${entry.expected}, got ${actual.line1}`);
    failed = true;
  }
  if (actual.line2 !== "the world is yours ...") {
    console.error(`${stamp}: tagline was ${JSON.stringify(actual.line2)}`);
    failed = true;
  }
}

if (greetingFor(at(9, 0), "Demo Client").line1 !== "Good Morning, Demo Client") {
  console.error("greeting line did not include the display name");
  failed = true;
}
if (GREETING_TAGLINE !== "the world is yours ...") {
  console.error(`tagline was ${JSON.stringify(GREETING_TAGLINE)}`);
  failed = true;
}

const beforeNoon = msUntilGreetingChange(at(11, 59));
if (beforeNoon < 50_000 || beforeNoon > 70_000) {
  console.error(`11:59 should refresh near 12:00, wait was ${beforeNoon} ms`);
  failed = true;
}

const previewCustomerName = "Demo Client";
const scott = signedInGreetingName({
  role: "admin",
  username: "scott",
  displayName: "Scott",
  customerName: previewCustomerName,
});
const erien = signedInGreetingName({
  role: "admin",
  username: "erien",
  displayName: "Erien",
  customerName: previewCustomerName,
});
const demo = signedInGreetingName({
  role: "customer",
  username: "demo",
  displayName: "Demo",
  customerName: "Demo Client",
});
const adminWithoutName = signedInGreetingName({
  role: "admin",
  username: "scott",
  displayName: "",
  customerName: previewCustomerName,
});

if (scott !== "Scott" || erien !== "Erien") {
  console.error(`admin greeting names were ${scott} / ${erien}`);
  failed = true;
}
if (scott === previewCustomerName || erien === previewCustomerName) {
  console.error("admin greeting used the previewed customer");
  failed = true;
}
if (demo !== "Demo Client") {
  console.error(`customer greeting used ${demo} instead of customerName`);
  failed = true;
}
if (adminWithoutName !== "Scott") {
  console.error(`admin without a display name used ${adminWithoutName}`);
  failed = true;
}
if (capitalisedUsername("scott") !== "Scott" || capitalisedUsername("erien") !== "Erien") {
  console.error("capitalised username fallback was wrong");
  failed = true;
}
if (greetingFor(at(9, 0), scott).line1 !== "Good Morning, Scott") {
  console.error("admin greeting used a name other than the signed-in display name");
  failed = true;
}
if (greetingFor(at(9, 0), erien).line1 !== "Good Morning, Erien") {
  console.error("erien greeting did not use Erien");
  failed = true;
}
if (greetingFor(at(9, 0), demo).line1 !== "Good Morning, Demo Client") {
  console.error("demo greeting did not use Demo Client");
  failed = true;
}

if (failed) process.exit(1);
console.log("Greeting boundaries hold at 11:59, 12:00, 16:59, and 17:00.");
console.log("Greeting name comes from the signed-in account.");
