/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import { evaluate, isAllowed, monthlyCostUsd, type Scenario } from "./engine.js";
import type { Dataset, Design, Spec } from "./types.js";

export interface FailureReport {
  scenario: Scenario;
  /** Plain-language suggestion when this scenario breaks a residency rule. */
  fix?: string;
}

export interface Analysis {
  design: Design;
  costUsd: number;
  withinBudget: boolean;
  normal: Scenario;
  normalFix?: string;
  failures: FailureReport[];
}

const list = (items: string[]): string => items.join(", ");
const ms = (value: number | null): string => (value === null ? "n/a" : `${Math.round(value)} ms`);

/** Cheapest region (not already in the design) that is allowed for all the given countries. */
function suggestRegion(ds: Dataset, spec: Spec, design: Design, countryCodes: string[]) {
  const countries = countryCodes.map((c) => ds.countryByCode.get(c)!);
  const options = ds.regions
    .filter((r) => !design.regions.includes(r.id))
    .filter((r) => countries.every((c) => isAllowed(spec, c, r)))
    .sort((a, b) => (ds.priceIndex[a.id] ?? 99) - (ds.priceIndex[b.id] ?? 99) || a.id.localeCompare(b.id));
  return options[0];
}

function fixFor(ds: Dataset, spec: Spec, design: Design, scenario: Scenario): string | undefined {
  if (scenario.violations.length === 0) return undefined;
  const countries = [...new Set(scenario.violations.map((v) => v.country))];

  const compliantRun = evaluate(ds, spec, design.regions, { failed: scenario.failed, routing: "compliant" });
  if (compliantRun.violations.length === 0) {
    const moved = compliantRun.assignments
      .filter((a) => countries.includes(a.country))
      .map((a) => `${a.country} -> ${a.region} (${ms(a.rttMs)})`);
    return `Set routing to "compliant". These users would then be served from: ${list(moved)}.`;
  }

  const stuck = [...new Set(compliantRun.violations.map((v) => v.country))];
  const candidate = suggestRegion(ds, spec, design, stuck);
  if (candidate) {
    const extra = monthlyCostUsd(ds, [candidate.id]);
    return `Add ${candidate.id} (${candidate.name}), about +$${extra}/mo, so a compliant region is always left. Then set routing to "compliant".`;
  }
  return `No region in the data satisfies the residency rules for ${list(stuck)}. Check the rule or add regions to data/regions.json.`;
}

/** Checks one design: normal operation, then the loss of each single region. */
export function analyze(ds: Dataset, spec: Spec, design: Design): Analysis {
  const costUsd = monthlyCostUsd(ds, design.regions);
  const normal = evaluate(ds, spec, design.regions, { routing: design.routing });
  const failures = design.regions.map((id): FailureReport => {
    const scenario = evaluate(ds, spec, design.regions, { failed: id, routing: design.routing });
    const fix = fixFor(ds, spec, design, scenario);
    return fix === undefined ? { scenario } : { scenario, fix };
  });
  const normalFix = fixFor(ds, spec, design, normal);
  return {
    design,
    costUsd,
    withinBudget: costUsd <= spec.budgetMonthlyUsd,
    normal,
    ...(normalFix === undefined ? {} : { normalFix }),
    failures,
  };
}
