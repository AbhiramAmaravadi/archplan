/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { analyze } from "../src/analyze.js";
import { loadDataset } from "../src/data.js";
import { evaluate, isAllowed, monthlyCostUsd } from "../src/engine.js";
import { haversineKm } from "../src/geo.js";
import { rttMs, weightedPercentile } from "../src/latency.js";
import { parseSpec } from "../src/spec.js";

const ds = loadDataset();

const spec = (yaml: string) => parseSpec(yaml, ds);

const BASE = `
budget_monthly_usd: 1000
users:
  US: 60
  IN: 25
  DE: 15
residency:
  - rule: gdpr_strict
`;

test("distance: Frankfurt to Mumbai is roughly 6,600 km", () => {
  const km = haversineKm(50.1, 8.7, 19.1, 72.9);
  assert.ok(km > 6300 && km < 6900, `got ${km}`);
});

test("latency grows with distance and a measured override wins", () => {
  const de = ds.countryByCode.get("DE")!;
  const near = ds.regionById.get("eu-central-1")!;
  const far = ds.regionById.get("ap-southeast-2")!;
  assert.ok(rttMs(ds.latency, de, near) < rttMs(ds.latency, de, far));
  const measured = { ...ds.latency, overrides: { "DE|eu-central-1": 3 } };
  assert.equal(rttMs(measured, de, near), 3);
});

test("weighted percentile picks the value covering the requested share", () => {
  const items = [
    { value: 10, weight: 0.5 },
    { value: 50, weight: 0.4 },
    { value: 200, weight: 0.1 },
  ];
  assert.equal(weightedPercentile(items, 0.5), 10);
  assert.equal(weightedPercentile(items, 0.9), 50);
  assert.equal(weightedPercentile(items, 0.95), 200);
  assert.equal(weightedPercentile([], 0.95), null);
});

test("users are served from the nearest region", () => {
  const s = spec(BASE);
  const r = evaluate(ds, s, ["us-east-1", "eu-central-1", "ap-south-1"], { routing: "nearest" });
  const region = (c: string) => r.assignments.find((a) => a.country === c)?.region;
  assert.equal(region("US"), "us-east-1");
  assert.equal(region("DE"), "eu-central-1");
  assert.equal(region("IN"), "ap-south-1");
  assert.equal(r.violations.length, 0);
});

test("no EU region at all breaks GDPR even in normal operation", () => {
  const s = spec(BASE);
  const r = evaluate(ds, s, ["us-east-1", "ap-south-1"], { routing: "nearest" });
  assert.ok(r.violations.some((v) => v.country === "DE"));
});

test("naive failover moves German data out of the EU, and the checker says so", () => {
  const s = spec(`${BASE}
design:
  regions: [us-east-1, eu-central-1, ap-south-1]
  routing: nearest
`);
  const a = analyze(ds, s, s.design!);
  const failure = a.failures.find((f) => f.scenario.failed === "eu-central-1")!;
  assert.ok(failure.scenario.violations.some((v) => v.country === "DE"));
  assert.match(failure.fix ?? "", /Add eu-/);
  // losing a non-EU region is fine
  const other = a.failures.find((f) => f.scenario.failed === "us-east-1")!;
  assert.equal(other.scenario.violations.length, 0);
});

test("a second EU region plus compliant routing keeps data in the EU after a failure", () => {
  const s = spec(BASE);
  const regions = ["us-east-1", "eu-central-1", "eu-west-1", "ap-south-1"];
  const r = evaluate(ds, s, regions, { failed: "eu-central-1", routing: "compliant" });
  assert.equal(r.violations.length, 0);
  assert.equal(r.assignments.find((a) => a.country === "DE")?.region, "eu-west-1");
});

test("the fix for a design that only needs compliant routing is to switch routing", () => {
  const s = spec(`${BASE}
design:
  regions: [us-east-1, eu-central-1, eu-west-1, ap-south-1]
  routing: nearest
`);
  const a = analyze(ds, s, s.design!);
  const failure = a.failures.find((f) => f.scenario.failed === "eu-central-1")!;
  // nearest failover from Germany may already pick the other EU region; either way no violation is allowed to be unexplained
  if (failure.scenario.violations.length > 0) assert.match(failure.fix ?? "", /routing to "compliant"/);
});

test("losing the only region leaves users with no healthy region", () => {
  const s = spec(BASE);
  const r = evaluate(ds, s, ["us-east-1"], { failed: "us-east-1", routing: "nearest" });
  assert.equal(r.p95Ms, null);
  assert.equal(r.violations.length, 3);
});

test("multiple residency rules must all hold", () => {
  const s = spec(`
budget_monthly_usd: 500
users: { DE: 1, IN: 1 }
residency:
  - rule: gdpr_strict
  - rule: india_local
`);
  const de = ds.countryByCode.get("DE")!;
  const frankfurt = ds.regionById.get("eu-central-1")!;
  const mumbai = ds.regionById.get("ap-south-1")!;
  assert.equal(isAllowed(s, de, frankfurt), true);
  assert.equal(isAllowed(s, de, mumbai), false);
});

test("cost adds up per region from the price data", () => {
  const one = monthlyCostUsd(ds, ["us-east-1"]);
  assert.equal(one, ds.referenceStackMonthlyUsd);
  assert.equal(monthlyCostUsd(ds, ["us-east-1", "us-east-2"]), one * 2);
});

test("bundled data is consistent", () => {
  assert.equal(new Set(ds.regions.map((r) => r.id)).size, ds.regions.length, "duplicate region id");
  assert.equal(new Set(ds.countries.map((c) => c.code)).size, ds.countries.length, "duplicate country code");
  for (const r of ds.regions) {
    assert.ok(r.lat >= -90 && r.lat <= 90 && r.lon >= -180 && r.lon <= 180, `${r.id} coordinates`);
    assert.ok(typeof ds.priceIndex[r.id] === "number", `${r.id} has no price`);
  }
  for (const c of ds.countries) {
    assert.ok(c.lat >= -90 && c.lat <= 90 && c.lon >= -180 && c.lon <= 180, `${c.code} coordinates`);
  }
  // Rule tokens must be a real country or jurisdiction (catches typos). A rule may name a place
  // that has no region yet, such as KR in the adequacy list.
  const tokens = new Set([
    ...ds.regions.flatMap((r) => [r.jurisdiction, r.country]),
    ...ds.countries.flatMap((c) => [c.jurisdiction, c.code]),
  ]);
  for (const rule of ds.rules) {
    for (const t of [...rule.usersIn, ...rule.allowedDataIn]) {
      assert.ok(tokens.has(t), `${rule.id}: unknown country or jurisdiction "${t}"`);
    }
  }
  for (const key of Object.keys(ds.latency.overrides)) {
    const [code, region] = key.split("|");
    assert.ok(ds.countryByCode.has(code!) && ds.regionById.has(region!), `bad override key ${key}`);
  }
});
