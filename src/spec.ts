/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import { parse } from "yaml";
import type { Dataset, Design, Residency, Routing, Spec, UserShare } from "./types.js";

/** Thrown for any problem in a spec file. The message is meant to be shown to the user. */
export class SpecError extends Error {}

const MAX_SPEC_BYTES = 100_000;
const MAX_USER_COUNTRIES = 50;
const MAX_DESIGN_REGIONS = 10;
const TOP_LEVEL_KEYS = new Set([
  "name",
  "budget_monthly_usd",
  "latency_target_ms",
  "users",
  "residency",
  "candidates",
  "design",
]);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function stringList(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === "string")) {
    throw new SpecError(`${where} must be a non-empty list of text values`);
  }
  return value as string[];
}

function number(value: unknown, where: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new SpecError(`${where} must be a number between ${min} and ${max}`);
  }
  return value;
}

/** Every jurisdiction or country code that appears in the data, used to catch typos in rules. */
function knownTokens(ds: Dataset): Set<string> {
  const tokens = new Set<string>();
  for (const c of ds.countries) {
    tokens.add(c.code);
    tokens.add(c.jurisdiction);
  }
  for (const r of ds.regions) {
    tokens.add(r.country);
    tokens.add(r.jurisdiction);
  }
  return tokens;
}

function parseResidency(raw: unknown, ds: Dataset): Residency[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new SpecError("residency must be a list");
  const tokens = knownTokens(ds);
  return raw.map((entry, i): Residency => {
    const where = `residency[${i}]`;
    if (!isRecord(entry)) throw new SpecError(`${where} must be an object`);
    if (typeof entry.rule === "string") {
      const rule = ds.rules.find((r) => r.id === entry.rule);
      if (!rule) {
        const known = ds.rules.map((r) => r.id).join(", ");
        throw new SpecError(`${where}: unknown rule "${entry.rule}". Known rules: ${known}`);
      }
      return { label: rule.name, usersIn: rule.usersIn, allowedDataIn: rule.allowedDataIn };
    }
    const usersIn = stringList(entry.users_in, `${where}.users_in`);
    const allowedDataIn = stringList(entry.allowed_data_in, `${where}.allowed_data_in`);
    for (const token of [...usersIn, ...allowedDataIn]) {
      if (!tokens.has(token)) throw new SpecError(`${where}: unknown country or jurisdiction "${token}"`);
    }
    return {
      label: `${usersIn.join("/")} users' data stays in ${allowedDataIn.join("/")}`,
      usersIn,
      allowedDataIn,
    };
  });
}

function parseUsers(raw: unknown, ds: Dataset): UserShare[] {
  if (!isRecord(raw) || Object.keys(raw).length === 0) {
    throw new SpecError("users must list at least one country, for example: US: 60");
  }
  const entries = Object.entries(raw);
  if (entries.length > MAX_USER_COUNTRIES) {
    throw new SpecError(`users can list at most ${MAX_USER_COUNTRIES} countries`);
  }
  const weights = entries.map(([code, weight]) => {
    if (!ds.countryByCode.has(code)) {
      throw new SpecError(`users: unknown country code "${code}". Use two-letter codes like US, IN, DE`);
    }
    return { code, weight: number(weight, `users.${code}`, Number.MIN_VALUE, 1e12) };
  });
  const total = weights.reduce((sum, w) => sum + w.weight, 0);
  return weights.map((w) => ({ code: w.code, share: w.weight / total }));
}

function regionIds(raw: unknown, where: string, ds: Dataset, max: number): string[] {
  const ids = stringList(raw, where);
  if (ids.length > max) throw new SpecError(`${where} can list at most ${max} regions`);
  for (const id of ids) {
    if (!ds.regionById.has(id)) throw new SpecError(`${where}: unknown region "${id}"`);
  }
  if (new Set(ids).size !== ids.length) throw new SpecError(`${where} lists the same region twice`);
  return ids;
}

function parseDesign(raw: unknown, ds: Dataset): Design | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) throw new SpecError("design must be an object");
  const routing = raw.routing ?? "nearest";
  if (routing !== "nearest" && routing !== "compliant") {
    throw new SpecError('design.routing must be "nearest" or "compliant"');
  }
  return {
    regions: regionIds(raw.regions, "design.regions", ds, MAX_DESIGN_REGIONS),
    routing: routing as Routing,
  };
}

/** Parses and validates a spec file. The file is treated as untrusted input. */
export function parseSpec(text: string, ds: Dataset): Spec {
  if (Buffer.byteLength(text, "utf8") > MAX_SPEC_BYTES) {
    throw new SpecError(`Spec file is too large (limit ${MAX_SPEC_BYTES} bytes)`);
  }
  let raw: unknown;
  try {
    raw = parse(text);
  } catch (e) {
    throw new SpecError(`Not valid YAML: ${(e as Error).message}`);
  }
  if (!isRecord(raw)) throw new SpecError("Spec must be a YAML object with keys like users and budget_monthly_usd");

  for (const key of Object.keys(raw)) {
    if (!TOP_LEVEL_KEYS.has(key)) {
      throw new SpecError(`Unknown key "${key}". Allowed keys: ${[...TOP_LEVEL_KEYS].join(", ")}`);
    }
  }

  const name = raw.name === undefined ? "Untitled" : String(raw.name).slice(0, 100);
  const budgetMonthlyUsd = number(raw.budget_monthly_usd, "budget_monthly_usd", 1, 10_000_000);
  const latencyTargetMs =
    raw.latency_target_ms === undefined ? 150 : number(raw.latency_target_ms, "latency_target_ms", 1, 2000);

  const spec: Spec = {
    name,
    budgetMonthlyUsd,
    latencyTargetMs,
    users: parseUsers(raw.users, ds),
    residency: parseResidency(raw.residency, ds),
  };
  if (raw.candidates !== undefined) {
    spec.candidates = regionIds(raw.candidates, "candidates", ds, ds.regions.length);
  }
  const design = parseDesign(raw.design, ds);
  if (design) spec.design = design;
  return spec;
}
