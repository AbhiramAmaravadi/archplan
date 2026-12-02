/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import { haversineKm } from "./geo.js";
import type { Country, LatencyModel, Region } from "./types.js";

/** True if this country-to-region latency comes from a real measurement rather than the model. */
export function isMeasured(model: LatencyModel, country: Country, region: Region): boolean {
  return typeof model.overrides[`${country.code}|${region.id}`] === "number";
}

/**
 * Round-trip time in ms from users in `country` to `region`.
 * A measured override wins; otherwise it is a distance-based ESTIMATE.
 */
export function rttMs(model: LatencyModel, country: Country, region: Region): number {
  const measured = model.overrides[`${country.code}|${region.id}`];
  if (typeof measured === "number") return measured;
  const km = haversineKm(country.lat, country.lon, region.lat, region.lon);
  return model.baseMs + model.msPerKm * km;
}

/** Weighted percentile (q between 0 and 1) of values, e.g. q=0.95 for p95. */
export function weightedPercentile(items: { value: number; weight: number }[], q: number): number | null {
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((sum, i) => sum + i.weight, 0);
  if (total <= 0) return null;
  let cumulative = 0;
  for (const item of sorted) {
    cumulative += item.weight;
    if (cumulative / total >= q - 1e-9) return item.value;
  }
  return sorted[sorted.length - 1]!.value;
}
