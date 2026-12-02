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
import { evaluate } from "../src/engine.js";
import {
  combineMeasurements,
  formatMeasurements,
  MEASUREMENTS_HEADER,
  MeasurementError,
  parseMeasurements,
} from "../src/measurements.js";
import { coverageLine } from "../src/report.js";
import { parseSpec } from "../src/spec.js";

const ds = loadDataset();
// Tests that compare "estimated" with "measured" must not depend on whatever real rows are in
// data/measurements/, so they start from a copy that has only the distance model.
const modelOnly = { ...ds, latency: { ...ds.latency, overrides: {} } };
const known = {
  countries: new Set(ds.countries.map((c) => c.code)),
  regions: new Set(ds.regions.map((r) => r.id)),
};
const parse = (body: string) => parseMeasurements(`${MEASUREMENTS_HEADER}\n${body}`, known);
const rejects = (text: string, pattern: RegExp) =>
  assert.throws(() => parseMeasurements(text, known), (e: unknown) => e instanceof MeasurementError && pattern.test(e.message));

test("a valid file parses; comments and blank lines are ignored", () => {
  const rows = parseMeasurements(
    `# comment\n\n${MEASUREMENTS_HEADER}\nIN,eu-central-1,128.4,7,2026-12-01,probe\r\n# another\nUS,us-east-1,25,5,2026-12-02,probe\n`,
    known,
  );
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { country: "IN", region: "eu-central-1", rttMs: 128.4, samples: 7, date: "2026-12-01", source: "probe" });
});

test("the bundled measurements file is valid", () => {
  // loadDataset() already parsed it; this guards against someone committing a bad row.
  assert.ok(ds.regions.length > 0);
});

test("bad rows are rejected and name the line", () => {
  rejects("country,region\nIN,x", /line 1.*header/);
  rejects(`${MEASUREMENTS_HEADER}\nZZ,us-east-1,10,5,2026-12-01,p`, /line 2.*unknown country "ZZ"/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,mars-1,10,5,2026-12-01,p`, /unknown region "mars-1"/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,us-east-1,0,5,2026-12-01,p`, /rtt_ms/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,us-east-1,99999,5,2026-12-01,p`, /rtt_ms/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,us-east-1,abc,5,2026-12-01,p`, /rtt_ms/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,us-east-1,10,0,2026-12-01,p`, /samples/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,us-east-1,10,2.5,2026-12-01,p`, /samples/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,us-east-1,10,5,12/01/2026,p`, /date/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,us-east-1,10,5,2026-13-45,p`, /date/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,us-east-1,10,5,2026-12-01,`, /source/);
  rejects(`${MEASUREMENTS_HEADER}\nUS,us-east-1,10,5,2026-12-01,a,b`, /6 columns/);
});

test("several rows for one pair combine with a weighted median", () => {
  const rows = parse("IN,eu-central-1,100,1,2026-12-01,a\nIN,eu-central-1,200,3,2026-12-02,b\nUS,us-east-1,25,5,2026-12-01,a");
  const combined = combineMeasurements(rows);
  assert.equal(combined["IN|eu-central-1"], 200); // the row with 3 of 4 samples decides
  assert.equal(combined["US|us-east-1"], 25);
});

test("one wildly wrong row cannot drag the combined value", () => {
  const rows = parse(
    "IN,eu-central-1,100,5,2026-12-01,a\nIN,eu-central-1,105,5,2026-12-01,b\nIN,eu-central-1,900,1,2026-12-01,evil",
  );
  assert.equal(combineMeasurements(rows)["IN|eu-central-1"], 105);
});

test("an even split takes the middle of the two middle values", () => {
  const rows = parse("IN,eu-central-1,100,2,2026-12-01,a\nIN,eu-central-1,200,2,2026-12-01,b");
  assert.equal(combineMeasurements(rows)["IN|eu-central-1"], 150);
});

test("errors name the file they came from", () => {
  assert.throws(
    () => parseMeasurements(`${MEASUREMENTS_HEADER}\nZZ,us-east-1,10,5,2026-12-01,p`, known, "IN-2026-12-05.csv"),
    /IN-2026-12-05\.csv line 2/,
  );
});

test("formatMeasurements round-trips through the parser", () => {
  const rows = parse("IN,eu-central-1,128.4,7,2026-12-01,probe");
  assert.deepEqual(parseMeasurements(formatMeasurements(rows), known), rows);
});

test("measured values replace the estimate and are flagged as measured", () => {
  const spec = parseSpec("budget_monthly_usd: 500\nusers: { US: 1, DE: 1 }", ds);
  const withData = { ...modelOnly, latency: { ...modelOnly.latency, overrides: { "DE|eu-central-1": 11 } } };

  const estimated = evaluate(modelOnly, spec, ["us-east-1", "eu-central-1"], { routing: "nearest" });
  const measured = evaluate(withData, spec, ["us-east-1", "eu-central-1"], { routing: "nearest" });

  const de = (s: typeof measured) => s.assignments.find((a) => a.country === "DE")!;
  assert.equal(de(estimated).measured, false);
  assert.equal(de(measured).measured, true);
  assert.equal(de(measured).rttMs, 11);
  assert.match(coverageLine(estimated), /all estimated/);
  assert.match(coverageLine(measured), /1 of 2 paths measured/);
});

test("a measurement can change which region is nearest", () => {
  // If real data says Mumbai is slower for India than the model thinks, routing should follow the data.
  const spec = parseSpec("budget_monthly_usd: 500\nusers: { IN: 1 }", ds);
  const regions = ["ap-south-1", "ap-southeast-1"];
  const before = evaluate(modelOnly, spec, regions, { routing: "nearest" }).assignments[0]!;
  assert.equal(before.region, "ap-south-1");
  const slowMumbai = { ...modelOnly, latency: { ...modelOnly.latency, overrides: { "IN|ap-south-1": 400, "IN|ap-southeast-1": 40 } } };
  const after = evaluate(slowMumbai, spec, regions, { routing: "nearest" }).assignments[0]!;
  assert.equal(after.region, "ap-southeast-1");
});
