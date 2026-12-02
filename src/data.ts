/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { combineMeasurements, parseMeasurements, type Measurement } from "./measurements.js";
import type { Country, Dataset, LatencyModel, Region, Rule } from "./types.js";

function readJson(name: string): Record<string, unknown> {
  const url = new URL(`../data/${name}`, import.meta.url);
  const parsed: unknown = JSON.parse(readFileSync(url, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`data/${name} must contain a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

function listOf<T>(file: Record<string, unknown>, key: string, name: string): T[] {
  const value = file[key];
  if (!Array.isArray(value)) throw new Error(`data/${name}: "${key}" must be a list`);
  return value as T[];
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** True for a plain dotted IPv4 address. Checked because these values are passed to the system ping command. */
export function isIPv4(value: string): boolean {
  const m = IPV4.exec(value);
  return m !== null && m.slice(1).every((o) => Number(o) <= 255);
}

function loadReachability(url: URL, regions: Region[]): Record<string, string[]> {
  const parsed: unknown = JSON.parse(readFileSync(url, "utf8"));
  const table = (parsed as { regions?: unknown }).regions;
  if (typeof table !== "object" || table === null || Array.isArray(table)) {
    throw new Error('data/aws-reachability.json: "regions" must be an object');
  }
  const known = new Set(regions.map((r) => r.id));
  const out: Record<string, string[]> = {};
  for (const [id, ips] of Object.entries(table)) {
    if (!known.has(id)) throw new Error(`data/aws-reachability.json: unknown region "${id}"`);
    if (!Array.isArray(ips) || !ips.every((ip) => typeof ip === "string" && isIPv4(ip))) {
      throw new Error(`data/aws-reachability.json: ${id} must be a list of IPv4 addresses`);
    }
    out[id] = ips as string[];
  }
  return out;
}

const MAX_MEASUREMENT_FILES = 1000;
const MAX_MEASUREMENT_FILE_BYTES = 1_000_000;

/** Folder holding the measurement files that ship with the project. */
export function measurementsDir(): string {
  return fileURLToPath(new URL("../data/measurements/", import.meta.url));
}

export interface MeasurementFile {
  /** File name, such as "US-2026-12-02.csv". */
  name: string;
  rows: Measurement[];
}

/**
 * Reads every .csv file in a folder, in name order. Each file is checked on its own, so an error
 * names the file and line. Symlinks and oversized files are refused.
 */
export function loadMeasurementFiles(
  dir: string,
  known: { countries: ReadonlySet<string>; regions: ReadonlySet<string> },
): MeasurementFile[] {
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir)
    .filter((n) => n.toLowerCase().endsWith(".csv"))
    .sort();
  if (names.length > MAX_MEASUREMENT_FILES) {
    throw new Error(`data/measurements has too many files (limit ${MAX_MEASUREMENT_FILES})`);
  }
  return names.map((name) => {
    const path = join(dir, name);
    const stat = lstatSync(path);
    if (!stat.isFile()) throw new Error(`data/measurements/${name} must be a regular file`);
    if (stat.size > MAX_MEASUREMENT_FILE_BYTES) throw new Error(`data/measurements/${name} is too large`);
    return { name, rows: parseMeasurements(readFileSync(path, "utf8"), known, name) };
  });
}

/** Loads the bundled data files (regions, countries, latency model, prices, rules). */
export function loadDataset(): Dataset {
  const regions = listOf<Region>(readJson("regions.json"), "regions", "regions.json");
  const countries = listOf<Country>(readJson("countries.json"), "countries", "countries.json");
  const rules = listOf<Rule>(readJson("rules.json"), "rules", "rules.json");
  const latency = readJson("latency.json") as unknown as LatencyModel;
  const prices = readJson("prices.json") as {
    referenceStackMonthlyUsd: number;
    priceIndex: Record<string, number>;
  };

  // Real measurements (every file in data/measurements/) win over the model. Hand-set overrides in
  // latency.json still work; a measured value for the same pair replaces them.
  const measured = combineMeasurements(
    loadMeasurementFiles(measurementsDir(), {
      countries: new Set(countries.map((c) => c.code)),
      regions: new Set(regions.map((r) => r.id)),
    }).flatMap((f) => f.rows),
  );

  const reachabilityUrl = new URL("../data/aws-reachability.json", import.meta.url);
  const reachability = existsSync(reachabilityUrl) ? loadReachability(reachabilityUrl, regions) : {};

  return {
    regions,
    countries,
    rules,
    latency: {
      baseMs: latency.baseMs,
      msPerKm: latency.msPerKm,
      overrides: { ...(latency.overrides ?? {}), ...measured },
    },
    referenceStackMonthlyUsd: prices.referenceStackMonthlyUsd,
    priceIndex: prices.priceIndex,
    reachability,
    regionById: new Map(regions.map((r) => [r.id, r])),
    countryByCode: new Map(countries.map((c) => [c.code, c])),
  };
}
