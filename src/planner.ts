/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import { evaluate, monthlyCostUsd, type Scenario } from "./engine.js";
import type { Dataset, Spec } from "./types.js";

export interface PlanOption {
  label: string;
  regions: string[];
  costUsd: number;
  normal: Scenario;
  /** Worst p95 over the loss of any single region, using compliant routing. */
  worstFailureP95Ms: number;
}

export interface PlanResult {
  options: PlanOption[];
  evaluated: number;
  feasibleCount: number;
  diagnostics: string[];
}

export const MAX_PLAN_REGIONS = 5;

/** All subsets of `items` with between 2 and `maxSize` members, in a stable order. */
export function* subsets<T>(items: T[], maxSize: number): Generator<T[]> {
  const pick: T[] = [];
  function* walk(start: number): Generator<T[]> {
    if (pick.length >= 2) yield [...pick];
    if (pick.length === maxSize) return;
    for (let i = start; i < items.length; i++) {
      pick.push(items[i]!);
      yield* walk(i + 1);
      pick.pop();
    }
  }
  yield* walk(0);
}

interface Candidate {
  regions: string[];
  costUsd: number;
  normal: Scenario;
  worstFailureP95Ms: number;
}

/** A design is resilient if it stays compliant in normal operation and after losing any one region. */
function assess(ds: Dataset, spec: Spec, regions: string[]): Candidate | null {
  const normal = evaluate(ds, spec, regions, { routing: "compliant" });
  if (normal.violations.length > 0 || normal.p95Ms === null) return null;
  let worst = normal.p95Ms;
  for (const failed of regions) {
    const s = evaluate(ds, spec, regions, { failed, routing: "compliant" });
    if (s.violations.length > 0 || s.p95Ms === null) return null;
    worst = Math.max(worst, s.p95Ms);
  }
  return { regions, costUsd: monthlyCostUsd(ds, regions), normal, worstFailureP95Ms: worst };
}

/**
 * Tries every combination of up to `maxRegions` regions and ranks the ones that fit the budget,
 * obey the residency rules, and survive the loss of any single region.
 * This is plain deterministic code, so every number can be traced and reproduced.
 */
export function plan(ds: Dataset, spec: Spec, maxRegions = 4): PlanResult {
  const limit = Math.min(Math.max(2, Math.floor(maxRegions)), MAX_PLAN_REGIONS);
  const pool = (spec.candidates ?? ds.regions.map((r) => r.id)).slice().sort();

  let evaluated = 0;
  const resilient: Candidate[] = [];
  for (const regions of subsets(pool, limit)) {
    evaluated++;
    const result = assess(ds, spec, regions);
    if (result) resilient.push(result);
  }

  const affordable = resilient.filter((c) => c.costUsd <= spec.budgetMonthlyUsd);
  const diagnostics: string[] = [];

  if (affordable.length === 0) {
    if (resilient.length === 0) {
      diagnostics.push(
        `No combination of up to ${limit} regions satisfies the residency rules and survives the loss of any one region. Check the rules and the candidates list.`,
      );
    } else {
      const cheapest = [...resilient].sort((a, b) => a.costUsd - b.costUsd)[0]!;
      diagnostics.push(
        `Nothing fits $${spec.budgetMonthlyUsd}/mo. The cheapest compliant, failure-tolerant design is ${cheapest.regions.join(" + ")} at about $${cheapest.costUsd}/mo.`,
      );
    }
    return { options: [], evaluated, feasibleCount: 0, diagnostics };
  }

  const score = (c: Candidate): number =>
    c.costUsd / spec.budgetMonthlyUsd + (c.normal.p95Ms ?? 0) / spec.latencyTargetMs;
  const tieBreak = (a: Candidate, b: Candidate): number => a.regions.join().localeCompare(b.regions.join());

  const cheapest = [...affordable].sort((a, b) => a.costUsd - b.costUsd || tieBreak(a, b))[0]!;
  const fastest = [...affordable].sort(
    (a, b) => (a.normal.p95Ms ?? 0) - (b.normal.p95Ms ?? 0) || a.costUsd - b.costUsd || tieBreak(a, b),
  )[0]!;
  const balanced = [...affordable].sort((a, b) => score(a) - score(b) || tieBreak(a, b))[0]!;

  // The same design can win more than one category; show it once with all its labels.
  const options: PlanOption[] = [];
  const byKey = new Map<string, PlanOption>();
  for (const [label, c] of [
    ["Cheapest", cheapest],
    ["Balanced", balanced],
    ["Fastest", fastest],
  ] as const) {
    const key = c.regions.join();
    const existing = byKey.get(key);
    if (existing) {
      existing.label += ` + ${label}`;
      continue;
    }
    const option: PlanOption = {
      label,
      regions: c.regions,
      costUsd: c.costUsd,
      normal: c.normal,
      worstFailureP95Ms: c.worstFailureP95Ms,
    };
    byKey.set(key, option);
    options.push(option);
  }
  return { options, evaluated, feasibleCount: affordable.length, diagnostics };
}
