/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import { isMeasured, rttMs, weightedPercentile } from "./latency.js";
import type { Country, Dataset, Region, Routing, Spec } from "./types.js";

export interface Assignment {
  country: string;
  share: number;
  region: string | null;
  rttMs: number | null;
  /** True when rttMs comes from a real measurement, false when it is the distance-based estimate. */
  measured: boolean;
  compliant: boolean;
}

export interface Violation {
  country: string;
  region: string | null;
  reason: string;
}

export interface Scenario {
  /** The region that is down in this scenario, or null for normal operation. */
  failed: string | null;
  routing: Routing;
  assignments: Assignment[];
  p95Ms: number | null;
  withinTargetPct: number;
  violations: Violation[];
}

/** True if residency rules let data of users in `country` be stored in `region`. */
export function isAllowed(spec: Spec, country: Country, region: Region): boolean {
  return spec.residency.every((req) => {
    const applies = req.usersIn.some((t) => t === country.jurisdiction || t === country.code);
    if (!applies) return true;
    return req.allowedDataIn.some((t) => t === region.jurisdiction || t === region.country);
  });
}

export function monthlyCostUsd(ds: Dataset, regionIds: string[]): number {
  return regionIds.reduce((sum, id) => {
    const index = ds.priceIndex[id];
    if (index === undefined) throw new Error(`No price data for region ${id}`);
    return sum + Math.round(ds.referenceStackMonthlyUsd * index);
  }, 0);
}

interface Scored {
  region: Region;
  ms: number;
}

const byLatency = (a: Scored, b: Scored): number => a.ms - b.ms || a.region.id.localeCompare(b.region.id);

/**
 * Works out which region serves each country, then latency and residency for that setup.
 * "nearest" sends users to the closest healthy region (what simple failover does).
 * "compliant" prefers the closest healthy region the residency rules allow.
 */
export function evaluate(
  ds: Dataset,
  spec: Spec,
  regionIds: string[],
  opts: { failed?: string | null; routing: Routing },
): Scenario {
  const failed = opts.failed ?? null;
  const healthy = regionIds.filter((id) => id !== failed).map((id) => ds.regionById.get(id)!);

  const assignments: Assignment[] = [];
  const violations: Violation[] = [];

  for (const user of spec.users) {
    const country = ds.countryByCode.get(user.code)!;
    const scored = healthy.map((region) => ({ region, ms: rttMs(ds.latency, country, region) })).sort(byLatency);
    const allowed = scored.filter((s) => isAllowed(spec, country, s.region));
    const pick = opts.routing === "compliant" && allowed.length > 0 ? allowed[0] : scored[0];

    if (!pick) {
      assignments.push({ country: user.code, share: user.share, region: null, rttMs: null, measured: false, compliant: false });
      violations.push({ country: user.code, region: null, reason: "no healthy region left to serve these users" });
      continue;
    }
    const compliant = isAllowed(spec, country, pick.region);
    assignments.push({
      country: user.code,
      share: user.share,
      region: pick.region.id,
      rttMs: pick.ms,
      measured: isMeasured(ds.latency, country, pick.region),
      compliant,
    });
    if (!compliant) {
      violations.push({
        country: user.code,
        region: pick.region.id,
        reason: `${country.name} users' data would be stored in ${pick.region.name} (${pick.region.jurisdiction}), which the residency rules do not allow`,
      });
    }
  }

  const served = assignments.filter((a) => a.rttMs !== null);
  const p95Ms =
    served.length === assignments.length
      ? weightedPercentile(served.map((a) => ({ value: a.rttMs!, weight: a.share })), 0.95)
      : null;
  const withinTarget = assignments
    .filter((a) => a.rttMs !== null && a.rttMs <= spec.latencyTargetMs)
    .reduce((sum, a) => sum + a.share, 0);

  return { failed, routing: opts.routing, assignments, p95Ms, withinTargetPct: withinTarget * 100, violations };
}
