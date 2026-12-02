/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadDataset } from "../src/data.js";
import { plan, subsets } from "../src/planner.js";
import { parseSpec, SpecError } from "../src/spec.js";

const ds = loadDataset();

const OK = `
budget_monthly_usd: 800
users: { US: 60, IN: 25, DE: 15 }
residency:
  - rule: gdpr_strict
`;

const rejects = (yaml: string, pattern: RegExp) =>
  assert.throws(() => parseSpec(yaml, ds), (e: unknown) => e instanceof SpecError && pattern.test(e.message));

test("a valid spec parses and shares are normalised", () => {
  const spec = parseSpec(OK, ds);
  assert.equal(spec.users.length, 3);
  assert.ok(Math.abs(spec.users.reduce((s, u) => s + u.share, 0) - 1) < 1e-9);
  assert.equal(spec.latencyTargetMs, 150);
});

test("bad specs are rejected with a clear message", () => {
  rejects("not: [valid", /Not valid YAML/);
  rejects("- a\n- b", /must be a YAML object/);
  rejects("budget_monthly_usd: 100\nusers: { ZZ: 1 }", /unknown country code "ZZ"/);
  rejects("budget_monthly_usd: 100\nusers: { US: -5 }", /users\.US/);
  rejects("budget_monthly_usd: 0\nusers: { US: 1 }", /budget_monthly_usd/);
  rejects("users: { US: 1 }", /budget_monthly_usd/);
  rejects("budget_monthly_usd: 100\nusers: { US: 1 }\nbudgt: 3", /Unknown key "budgt"/);
  rejects("budget_monthly_usd: 100\nusers: { US: 1 }\nresidency:\n  - rule: nope", /unknown rule "nope"/);
  rejects("budget_monthly_usd: 100\nusers: { US: 1 }\nresidency:\n  - users_in: [EU]\n    allowed_data_in: [MARS]", /MARS/);
  rejects("budget_monthly_usd: 100\nusers: { US: 1 }\ndesign:\n  regions: [mars-west-1]", /unknown region/);
  rejects("budget_monthly_usd: 100\nusers: { US: 1 }\ndesign:\n  regions: [us-east-1, us-east-1]", /twice/);
  rejects("budget_monthly_usd: 100\nusers: { US: 1 }\ndesign:\n  regions: [us-east-1]\n  routing: fast", /routing/);
});

test("oversized spec files are refused", () => {
  rejects(`${OK}\n# ${"x".repeat(200_000)}`, /too large/);
});

test("custom residency rules work", () => {
  const spec = parseSpec(
    "budget_monthly_usd: 100\nusers: { IN: 1 }\nresidency:\n  - users_in: [IN]\n    allowed_data_in: [IN]",
    ds,
  );
  assert.deepEqual(spec.residency[0]?.allowedDataIn, ["IN"]);
});

test("subsets yields every combination of 2..max regions exactly once", () => {
  const all = [...subsets(["a", "b", "c", "d"], 3)].map((s) => s.join(""));
  assert.deepEqual(all.sort(), ["ab", "abc", "abd", "ac", "acd", "ad", "bc", "bcd", "bd", "cd"]);
});

test("plan returns compliant, affordable, failure-tolerant options", () => {
  const spec = parseSpec(OK, ds);
  const result = plan(ds, spec, 4);
  assert.ok(result.options.length > 0);
  for (const o of result.options) {
    assert.ok(o.costUsd <= spec.budgetMonthlyUsd);
    assert.ok(o.regions.length >= 2);
    // GDPR plus surviving the loss of one region needs two EU regions
    const eu = o.regions.filter((id) => ds.regionById.get(id)?.jurisdiction === "EU");
    assert.ok(eu.length >= 2, `${o.regions.join()} has fewer than 2 EU regions`);
    assert.equal(o.normal.violations.length, 0);
  }
});

test("plan is deterministic", () => {
  const spec = parseSpec(OK, ds);
  assert.deepEqual(plan(ds, spec, 4), plan(ds, spec, 4));
});

test("plan explains when the budget is too small", () => {
  const spec = parseSpec(OK.replace("800", "100"), ds);
  const result = plan(ds, spec, 4);
  assert.equal(result.options.length, 0);
  assert.match(result.diagnostics.join(" "), /Nothing fits \$100\/mo.*at about \$\d+\/mo/);
});

test("plan honours a candidates list", () => {
  const spec = parseSpec(`${OK}candidates: [us-east-1, eu-central-1, eu-west-1, ap-south-1]\n`, ds);
  const result = plan(ds, spec, 4);
  for (const o of result.options) {
    for (const id of o.regions) assert.ok(spec.candidates!.includes(id));
  }
});
