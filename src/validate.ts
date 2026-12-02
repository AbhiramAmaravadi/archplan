/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import { haversineKm } from "./geo.js";
import { rttMs } from "./latency.js";
import type { MeasurementFile } from "./data.js";
import type { Measurement } from "./measurements.js";
import type { Dataset } from "./types.js";

export interface Finding {
  level: "error" | "warning";
  file: string;
  /** 1-based position among the data rows of that file. */
  row: number;
  message: string;
}

/** Light in a vacuum covers about 299.79 km per ms, so a round trip needs at least distance / 149.9 ms. */
const KM_PER_MS_ROUND_TRIP = 299.792458 / 2;
/**
 * A country is one point in our data, but real users can be far from it (a big country is
 * thousands of km across), so this much distance is forgiven before a value counts as impossible.
 */
const COUNTRY_SLACK_KM = 1500;
const MIN_SAMPLES = 3;
const OUTLIER_FRACTION = 0.5;
const MODEL_RATIO_LIMIT = 3;

const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};

/**
 * Strict checks for measurement files, meant for contributions and CI.
 * Errors mean the row must not be merged. Warnings mean a human should take a look.
 * `today` is a YYYY-MM-DD date, passed in so tests are deterministic.
 */
export function validateMeasurements(ds: Dataset, files: MeasurementFile[], today: string): Finding[] {
  const findings: Finding[] = [];
  const add = (level: Finding["level"], file: string, row: number, message: string): void => {
    findings.push({ level, file, row, message });
  };

  const seen = new Map<string, string>();
  const groups = new Map<string, { file: string; row: number; m: Measurement }[]>();

  for (const file of files) {
    file.rows.forEach((m, i) => {
      const row = i + 1;
      const country = ds.countryByCode.get(m.country)!;
      const region = ds.regionById.get(m.region)!;

      if (m.samples < MIN_SAMPLES) add("error", file.name, row, `needs at least ${MIN_SAMPLES} samples, has ${m.samples}`);
      if (m.date > today) add("error", file.name, row, `date ${m.date} is in the future`);

      const fingerprint = [m.country, m.region, m.rttMs, m.samples, m.date, m.source].join(",");
      const first = seen.get(fingerprint);
      if (first) add("error", file.name, row, `exact duplicate of a row in ${first}`);
      else seen.set(fingerprint, file.name);

      const km = haversineKm(country.lat, country.lon, region.lat, region.lon);
      const floorMs = Math.max(0, km - COUNTRY_SLACK_KM) / KM_PER_MS_ROUND_TRIP;
      if (m.rttMs < floorMs) {
        add(
          "error",
          file.name,
          row,
          `${m.rttMs} ms from ${m.country} to ${m.region} is faster than light allows (at least ${Math.ceil(floorMs)} ms)`,
        );
      }

      const estimate = rttMs({ ...ds.latency, overrides: {} }, country, region);
      const ratio = m.rttMs / estimate;
      if (ratio > MODEL_RATIO_LIMIT || ratio < 1 / MODEL_RATIO_LIMIT) {
        add(
          "warning",
          file.name,
          row,
          `${m.rttMs} ms is very different from the distance estimate of ${Math.round(estimate)} ms for ${m.country} to ${m.region}`,
        );
      }

      const key = `${m.country}|${m.region}`;
      const list = groups.get(key) ?? [];
      list.push({ file: file.name, row, m });
      groups.set(key, list);
    });
  }

  // With three or more rows for one path, flag any row far from what the others say.
  for (const [key, list] of groups) {
    if (list.length < 3) continue;
    const mid = median(list.map((x) => x.m.rttMs));
    for (const { file, row, m } of list) {
      if (Math.abs(m.rttMs - mid) / mid > OUTLIER_FRACTION) {
        add("warning", file, row, `${m.rttMs} ms is more than 50% away from the median ${mid} ms of ${list.length} rows for ${key}`);
      }
    }
  }
  return findings;
}

/** A short summary of what the data covers, for contributors. */
export function coverageSummary(files: MeasurementFile[], ds: Dataset): string {
  const rows = files.flatMap((f) => f.rows);
  const countries = [...new Set(rows.map((r) => r.country))].sort();
  const pairs = new Set(rows.map((r) => `${r.country}|${r.region}`));
  const awsRegions = ds.regions.length;
  return (
    `${rows.length} rows in ${files.length} file(s), covering ${pairs.size} country-region paths ` +
    `from ${countries.length} countr${countries.length === 1 ? "y" : "ies"}` +
    (countries.length ? ` (${countries.join(", ")})` : "") +
    `. Full coverage would be ${ds.countries.length * awsRegions} paths.`
  );
}
