import { readFileSync } from "node:fs";

const baseUrl = process.env.GLOBE_BASE_URL || "http://127.0.0.1:8787";
const DEMO_CUSTOMER_ID = "00000000-0000-4000-8000-000000000001";

function readSecret(name) {
  if (process.env[name]) return process.env[name];
  const text = readFileSync(new URL("../.dev.vars", import.meta.url), "utf8");
  const line = text.split("\n").find((entry) => entry.startsWith(`${name}=`));
  if (!line) throw new Error(`${name} is not set.`);
  return line.slice(name.length + 1);
}

async function login(username, password) {
  const body = new FormData();
  body.set("username", username);
  body.set("password", password);
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    body,
    redirect: "manual",
  });
  const cookie = response.headers.get("set-cookie");
  if (!cookie) throw new Error(`${username} login did not set a session cookie`);
  return cookie.split(";")[0];
}

async function getJson(path, cookie) {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: { cookie },
  });
  const data = await response.json().catch(() => ({}));
  return { status: response.status, data };
}

let failed = false;
function fail(message) {
  failed = true;
  console.error(message);
}

const demoCookie = await login("demo", readSecret("GLOBE_DEMO_PASSWORD"));
const scottCookie = await login("scott", readSecret("GLOBE_SCOTT_PASSWORD"));

const demoOwn = await getJson("/api/trips", demoCookie);
const demoOther = await getJson(`/api/trips?customerId=${DEMO_CUSTOMER_ID}x`, demoCookie);
const demoPreview = await getJson("/api/preview-customers", demoCookie);
const adminDefault = await getJson("/api/trips", scottCookie);
const adminDemo = await getJson(`/api/trips?customerId=${DEMO_CUSTOMER_ID}`, scottCookie);
const adminPreview = await getJson("/api/preview-customers", scottCookie);
const adminMissing = await getJson("/api/trips?customerId=missing-customer", scottCookie);

console.log(`demo own trips: ${demoOwn.status} count ${demoOwn.data.trips?.length ?? 0}`);
console.log(`demo other customer: ${demoOther.status}`);
console.log(`demo preview list: ${demoPreview.status}`);
console.log(
  `admin default trips: ${adminDefault.status} customer ${adminDefault.data.customerId ?? "none"} count ${adminDefault.data.trips?.length ?? 0}`,
);
console.log(`admin demo trips: ${adminDemo.status} count ${adminDemo.data.trips?.length ?? 0}`);
console.log(`admin preview list: ${adminPreview.status} count ${adminPreview.data.customers?.length ?? 0}`);
console.log(`admin missing customer: ${adminMissing.status}`);

if (demoOwn.status !== 200 || !(demoOwn.data.trips?.length > 0)) fail("demo should see its own trips");
if (demoOther.status !== 403) fail("demo must be forbidden from another customer id");
if (demoPreview.status !== 403) fail("demo must be forbidden from the preview customer list");
if (adminDefault.status !== 200 || adminDefault.data.customerId !== DEMO_CUSTOMER_ID) {
  fail("admin default view should open the demo customer when that trip is the only one");
}
if (!(adminDefault.data.trips?.length > 0)) fail("admin default view should include the demo trip");
if (adminDemo.status !== 200 || !(adminDemo.data.trips?.length > 0)) {
  fail("admin should be able to preview the demo customer trips");
}
if (adminPreview.status !== 200 || !(adminPreview.data.customers?.length > 0)) {
  fail("admin should receive the preview customer list");
}
if (adminMissing.status !== 404) fail("admin request for an unknown customer should 404");

if (failed) {
  console.error("Admin preview authorization checks failed.");
  process.exit(1);
}
console.log("Admin preview authorization checks passed.");
