/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadDataset, loadMeasurementFiles, measurementsDir } from "../src/data.js";
import { MEASUREMENTS_HEADER, MeasurementError, parseMeasurements } from "../src/measurements.js";
import { coverageSummary, validateMeasurements } from "../src/validate.js";

const ds = loadDataset();
const known = {
  countries: new Set(ds.countries.map((c) => c.code)),
  regions: new Set(ds.regions.map((r) => r.id)),
};
const TODAY = "2026-12-10";

const file = (name: string, body: string) => ({
  name,
  rows: parseMeasurements(`${MEASUREMENTS_HEADER}\n${body}`, known, name),
});
const check = (...files: ReturnType<typeof file>[]) => validateMeasurements(ds, files, TODAY);
const errors = (f: ReturnType<typeof check>) => f.filter((x) => x.level === "error");
const warnings = (f: ReturnType<typeof check>) => f.filter((x) => x.level === "warning");

test("the data shipped in the repository passes the strict checks", () => {
  const files = loadMeasurementFiles(measurementsDir(), known);
  assert.deepEqual(errors(validateMeasurements(ds, files, new Date().toISOString().slice(0, 10))), []);
});

test("a believable contribution has no findings", () => {
  assert.deepEqual(check(file("IN.csv", "IN,eu-central-1,128,7,2026-12-01,probe\nIN,ap-south-1,20,7,2026-12-01,probe")), []);
});

test("a value faster than the speed of light is an error", () => {
  const f = check(file("fake.csv", "US,ap-southeast-2,5,10,2026-12-01,probe"));
  assert.equal(errors(f).length, 1);
  assert.match(errors(f)[0]!.message, /faster than light/);
});

test("the distance forgiveness for big countries still lets a close-by user through", () => {
  // A user in the western US really can be ~30 ms from us-west-2 even though the country point is far east of it.
  assert.deepEqual(errors(check(file("ok.csv", "US,us-west-2,28,5,2026-12-01,probe"))), []);
});

test("too few samples, future dates and exact duplicates are errors", () => {
  const f = check(
    file("a.csv", "IN,eu-central-1,128,2,2026-12-01,probe"),
    file("b.csv", "IN,eu-central-1,128,7,2027-06-01,probe\nIN,ap-south-1,20,7,2026-12-01,probe"),
    file("c.csv", "IN,ap-south-1,20,7,2026-12-01,probe"),
  );
  const messages = errors(f).map((x) => x.message).join(" | ");
  assert.match(messages, /at least 3 samples/);
  assert.match(messages, /in the future/);
  assert.match(messages, /exact duplicate of a row in b\.csv/);
  assert.equal(errors(f).find((x) => /duplicate/.test(x.message))!.file, "c.csv");
});

test("a value far from the distance estimate is a warning, not an error", () => {
  const f = check(file("odd.csv", "DE,eu-central-1,60,5,2026-12-01,probe"));
  assert.equal(errors(f).length, 0);
  assert.match(warnings(f)[0]!.message, /very different from the distance estimate/);
});

test("one row far from the others for the same path is flagged", () => {
  const f = check(
    file("a.csv", "IN,eu-central-1,120,5,2026-12-01,p"),
    file("b.csv", "IN,eu-central-1,125,5,2026-12-02,p"),
    file("c.csv", "IN,eu-central-1,130,5,2026-12-03,p"),
    file("d.csv", "IN,eu-central-1,300,5,2026-12-04,p"),
  );
  const outliers = warnings(f).filter((x) => /median/.test(x.message));
  assert.equal(outliers.length, 1);
  assert.equal(outliers[0]!.file, "d.csv");
});

test("coverage summary counts rows, paths and countries", () => {
  const files = [file("a.csv", "IN,eu-central-1,128,7,2026-12-01,p\nUS,us-east-1,27,7,2026-12-01,p")];
  const text = coverageSummary(files, ds);
  assert.match(text, /2 rows in 1 file\(s\), covering 2 country-region paths from 2 countries \(IN, US\)/);
});

test("loading a folder: reads every csv in name order, ignores other files, names the bad file", () => {
  const dir = mkdtempSync(join(tmpdir(), "archplan-"));
  writeFileSync(join(dir, "B-2026-12-02.csv"), `${MEASUREMENTS_HEADER}\nUS,us-east-1,27,5,2026-12-02,p\n`);
  writeFileSync(join(dir, "A-2026-12-01.csv"), `${MEASUREMENTS_HEADER}\nIN,ap-south-1,20,5,2026-12-01,p\n`);
  writeFileSync(join(dir, "notes.txt"), "not data");
  const files = loadMeasurementFiles(dir, known);
  assert.deepEqual(files.map((f) => f.name), ["A-2026-12-01.csv", "B-2026-12-02.csv"]);

  writeFileSync(join(dir, "C-bad.csv"), `${MEASUREMENTS_HEADER}\nQQ,us-east-1,27,5,2026-12-02,p\n`);
  assert.throws(() => loadMeasurementFiles(dir, known), (e: unknown) => e instanceof MeasurementError && /C-bad\.csv line 2/.test(e.message));
});

test("a missing folder means no measurements, not an error", () => {
  assert.deepEqual(loadMeasurementFiles(join(tmpdir(), "archplan-does-not-exist"), known), []);
});

test("a symlink in the data folder is refused", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "archplan-"));
  const target = join(dir, "real.txt");
  writeFileSync(target, `${MEASUREMENTS_HEADER}\nUS,us-east-1,27,5,2026-12-02,p\n`);
  const folder = join(dir, "data");
  mkdirSync(folder);
  try {
    symlinkSync(target, join(folder, "link.csv"));
  } catch (e) {
    // Windows only lets administrators (or Developer Mode) create symlinks. Linux CI still runs this check.
    if ((e as NodeJS.ErrnoException).code === "EPERM") {
      t.skip("this system does not allow creating symlinks");
      return;
    }
    throw e;
  }
  assert.throws(() => loadMeasurementFiles(folder, known), /regular file/);
});

test("an oversized file is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "archplan-"));
  writeFileSync(join(dir, "big.csv"), `${MEASUREMENTS_HEADER}\n# ${"x".repeat(1_100_000)}\n`);
  assert.throws(() => loadMeasurementFiles(dir, known), /too large/);
});
