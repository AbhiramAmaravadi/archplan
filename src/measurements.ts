/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
/**
 * Real latency measurements, one row per (user country, region) measurement run.
 *
 * File format (every .csv file in data/measurements/), with this exact header:
 *   country,region,rtt_ms,samples,date,source
 *   IN,eu-central-1,128.4,7,2026-12-01,archplan-probe/tcp-connect
 *
 * Lines starting with # and blank lines are ignored. Several rows for the same pair are combined
 * into one number with a weighted median, so a single bad row cannot move the result.
 */

export const MEASUREMENTS_HEADER = "country,region,rtt_ms,samples,date,source";

export interface Measurement {
  country: string;
  region: string;
  rttMs: number;
  samples: number;
  date: string;
  source: string;
}

/** Thrown for a bad measurements file. The message names the line so it is easy to fix. */
export class MeasurementError extends Error {}

const MAX_ROWS = 100_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseMeasurements(
  text: string,
  known: { countries: ReadonlySet<string>; regions: ReadonlySet<string> },
  /** Name shown in error messages, normally the file name. */
  label = "measurements",
): Measurement[] {
  const fail = (line: number, message: string): never => {
    throw new MeasurementError(`${label} line ${line}: ${message}`);
  };
  const rows: Measurement[] = [];
  let sawHeader = false;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i]!.trim();
    if (line === "" || line.startsWith("#")) continue;

    if (!sawHeader) {
      if (line !== MEASUREMENTS_HEADER) fail(lineNo, `the header must be exactly "${MEASUREMENTS_HEADER}"`);
      sawHeader = true;
      continue;
    }
    if (rows.length >= MAX_ROWS) fail(lineNo, `too many rows (limit ${MAX_ROWS})`);

    const parts = line.split(",");
    if (parts.length !== 6) fail(lineNo, `expected 6 columns but found ${parts.length} (commas are not allowed inside values)`);
    const [country, region, rtt, samples, date, source] = parts.map((p) => p.trim()) as [
      string, string, string, string, string, string,
    ];

    if (!known.countries.has(country)) fail(lineNo, `unknown country "${country}"`);
    if (!known.regions.has(region)) fail(lineNo, `unknown region "${region}"`);
    const rttMs = Number(rtt);
    if (!Number.isFinite(rttMs) || rttMs < 0.1 || rttMs > 2000) fail(lineNo, `rtt_ms must be between 0.1 and 2000, got "${rtt}"`);
    const n = Number(samples);
    if (!Number.isInteger(n) || n < 1 || n > 1_000_000) fail(lineNo, `samples must be a whole number from 1 to 1000000, got "${samples}"`);
    if (!DATE_RE.test(date) || Number.isNaN(Date.parse(date))) fail(lineNo, `date must look like 2026-12-01, got "${date}"`);
    if (source === "" || source.length > 60) fail(lineNo, "source must be 1 to 60 characters");

    rows.push({ country, region, rttMs, samples: n, date, source });
  }
  return rows;
}

/**
 * Combines rows per (country, region) into one value using a weighted median (weights are `samples`).
 * Unlike an average, one wrong or malicious row cannot drag the result far.
 * Key is "COUNTRY|region-id".
 */
export function combineMeasurements(rows: Measurement[]): Record<string, number> {
  const groups = new Map<string, Measurement[]>();
  for (const r of rows) {
    const key = `${r.country}|${r.region}`;
    const list = groups.get(key);
    if (list) list.push(r);
    else groups.set(key, [r]);
  }
  const out: Record<string, number> = {};
  for (const [key, list] of groups) out[key] = weightedMedian(list);
  return out;
}

function weightedMedian(list: Measurement[]): number {
  const sorted = [...list].sort((a, b) => a.rttMs - b.rttMs);
  const total = sorted.reduce((sum, r) => sum + r.samples, 0);
  let cumulative = 0;
  for (let i = 0; i < sorted.length; i++) {
    cumulative += sorted[i]!.samples;
    if (cumulative * 2 >= total) {
      // Exactly half the weight on each side: take the middle of the two values.
      const exact = cumulative * 2 === total && i + 1 < sorted.length;
      const value = exact ? (sorted[i]!.rttMs + sorted[i + 1]!.rttMs) / 2 : sorted[i]!.rttMs;
      return Math.round(value * 10) / 10;
    }
  }
  return sorted[sorted.length - 1]!.rttMs;
}

export function formatMeasurements(rows: Measurement[]): string {
  const body = rows.map((r) => [r.country, r.region, r.rttMs, r.samples, r.date, r.source].join(","));
  return [MEASUREMENTS_HEADER, ...body].join("\n") + "\n";
}
