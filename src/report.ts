/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import type { Analysis } from "./analyze.js";
import type { PlanResult } from "./planner.js";
import type { Scenario } from "./engine.js";
import type { Spec } from "./types.js";

const ms = (value: number | null): string => (value === null ? "n/a" : `${Math.round(value)} ms`);
const usd = (value: number): string => `$${value.toLocaleString("en-US")}`;
const pct = (value: number): string => `${Math.round(value)}%`;

function countryLines(s: Scenario): string[] {
  return s.assignments.map((a) => {
    const where = a.region ?? "(nobody)";
    const mark = a.compliant ? " " : "!";
    const kind = a.rttMs === null ? "" : a.measured ? "  measured" : "  estimated";
    return `    ${mark} ${a.country.padEnd(3)} ${String(Math.round(a.share * 100)).padStart(3)}%  ->  ${where.padEnd(15)} ${ms(a.rttMs)}${kind}`;
  });
}

/** One line saying how much of the latency in a scenario is real measurement vs estimate. */
export function coverageLine(s: Scenario): string {
  const served = s.assignments.filter((a) => a.rttMs !== null);
  const measured = served.filter((a) => a.measured).length;
  if (measured === 0) {
    return "Latency data: all estimated from distance (no real measurements for these paths yet).";
  }
  return `Latency data: ${measured} of ${served.length} paths measured, the rest estimated from distance.`;
}

function summary(s: Scenario): string {
  return `p95 ${ms(s.p95Ms)}, ${pct(s.withinTargetPct)} of users within target`;
}

const NOTE =
  "Note: latency is a distance-based estimate, prices are illustrative, and residency rules are simplified. Not legal advice. See the README.";

/** Plain-text report for `archplan check`. */
export function renderAnalysis(spec: Spec, a: Analysis): string {
  const out: string[] = [];
  out.push(`${spec.name}`);
  out.push(`Regions: ${a.design.regions.join(", ")}   Routing: ${a.design.routing}`);
  out.push(
    `Cost: ${usd(a.costUsd)}/mo (budget ${usd(spec.budgetMonthlyUsd)}) ${a.withinBudget ? "OK" : "OVER BUDGET"}`,
  );
  out.push("");
  out.push(`Normal operation: ${summary(a.normal)}`);
  out.push(...countryLines(a.normal));
  out.push(`  ${coverageLine(a.normal)}`);
  if (a.normal.violations.length > 0) {
    out.push("  FAIL residency:");
    for (const v of a.normal.violations) out.push(`    - ${v.reason}`);
    if (a.normalFix) out.push(`  Fix: ${a.normalFix}`);
  } else {
    out.push("  OK residency");
  }

  for (const f of a.failures) {
    out.push("");
    out.push(`If ${f.scenario.failed} fails: ${summary(f.scenario)}`);
    if (f.scenario.violations.length === 0) {
      out.push("  OK residency");
      continue;
    }
    out.push("  FAIL residency:");
    for (const v of f.scenario.violations) out.push(`    - ${v.reason}`);
    if (f.fix) out.push(`  Fix: ${f.fix}`);
  }
  out.push("");
  out.push(NOTE);
  return out.join("\n");
}

/** Plain-text report for `archplan plan`. */
export function renderPlan(spec: Spec, p: PlanResult): string {
  const out: string[] = [];
  out.push(`${spec.name}`);
  out.push(
    `Budget ${usd(spec.budgetMonthlyUsd)}/mo, latency target ${spec.latencyTargetMs} ms, ${spec.residency.length} residency rule(s)`,
  );
  out.push(`Tried ${p.evaluated.toLocaleString("en-US")} region combinations; ${p.feasibleCount} fit all constraints.`);
  out.push("");

  if (p.options.length === 0) {
    for (const d of p.diagnostics) out.push(d);
  }
  p.options.forEach((o, i) => {
    out.push(`Option ${i + 1}: ${o.label}`);
    out.push(`  Regions:  ${o.regions.join(", ")}`);
    out.push(`  Cost:     ${usd(o.costUsd)}/mo`);
    out.push(`  Latency:  ${summary(o.normal)}`);
    out.push(`  If any one region fails: worst p95 ${ms(o.worstFailureP95Ms)}, residency still OK`);
    out.push(...countryLines(o.normal));
    out.push(`  ${coverageLine(o.normal)}`);
    out.push("  Use in a spec:");
    out.push("    design:");
    out.push(`      regions: [${o.regions.join(", ")}]`);
    out.push("      routing: compliant");
    out.push("");
  });
  out.push(NOTE);
  return out.join("\n");
}
