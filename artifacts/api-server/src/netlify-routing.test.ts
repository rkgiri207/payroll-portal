import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

test("Netlify preserves API, public payslip, and SPA request paths", () => {
  const config = readFileSync(path.join(repositoryRoot, "netlify.toml"), "utf8");

  assert.match(config, /from = "\/api\/\*"\s+to = "\/.netlify\/functions\/api\/:splat"/s);
  assert.match(config, /from = "\/p\/\*"\s+to = "\/.netlify\/functions\/api\/p\/:splat"/s);
  assert.match(config, /from = "\/\*"\s+to = "\/index\.html"/s);
});

test("the employee page rules never take over public payslip links (/p/...)", () => {
  const redirects = readFileSync(path.join(repositoryRoot, "artifacts/payroll-portal/public/_redirects"), "utf8");
  const headers = readFileSync(path.join(repositoryRoot, "artifacts/payroll-portal/public/_headers"), "utf8");
  const rules = redirects.split("\n").map(l => l.trim()).filter(l => l && !l.startsWith("#")).map(l => l.split(/\s+/)[0]);

  // _redirects is read before netlify.toml, so a rule here would shadow the payslip rule there.
  assert.ok(!rules.some(r => r === "/p" || r.startsWith("/p/")), "no _redirects rule may start with /p/ : " + rules.join(", "));
  assert.deepEqual(rules.sort(), ["/a/*", "/attendance", "/l/*", "/pm/*"], "the three employee pages, each on its own path, plus the portal page that shares a file name with the first");
  assert.match(redirects, /^\/attendance\s+\/index\.html\s+200!/m);
  assert.match(redirects, /^\/pm\/\*\s+\/permission\.html\s+200/m);
  // The no-store / no-referrer headers for the one-time links must not be put on payslip links either.
  assert.ok(!/^\/p\/\*/m.test(headers), "no header rule for /p/*");
  assert.match(headers, /^\/pm\/\*/m);
});

test("the first visit does not download the payslip PDF code or the attendance screens", () => {
  const app = readFileSync(path.join(repositoryRoot, "artifacts/payroll-portal/src/App.tsx"), "utf8");
  // Pages are loaded when opened (lazy), so the first download stays small. A plain import would put them back.
  for (const page of ["payslips/index", "payroll/index", "attendance/dashboard", "attendance/setup", "attendance/leave-reports", "attendance/leave-policies"]) {
    assert.ok(!new RegExp(`^import \w+ from '@/pages/${page.replace("/", "\/")}'`, "m").test(app), `${page} must not be a plain import`);
    assert.ok(app.includes(`lazy(() => import('@/pages/${page}'))`), `${page} must be loaded lazily`);
  }
});
