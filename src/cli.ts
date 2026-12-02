#!/usr/bin/env node
/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { analyze } from "./analyze.js";
import { DraftError, draftSpec, httpComplete, llmConfigFromEnv, renderDraft } from "./draft.js";
import { loadDataset, loadMeasurementFiles, measurementsDir } from "./data.js";
import { parseMeasurements, MeasurementError } from "./measurements.js";
import { formatMeasurements } from "./measurements.js";
import { plan } from "./planner.js";
import { probeRegions, probeRegionsIcmp } from "./probe.js";
import { renderAnalysis, renderPlan } from "./report.js";
import { parseSpec, SpecError } from "./spec.js";
import { coverageSummary, validateMeasurements } from "./validate.js";

const HELP = `archplan - plan where your servers should live, and check the plan.

Usage:
  archplan check <spec.yaml>        Check the design in the spec (latency, cost, residency, failover)
  archplan plan  <spec.yaml>        Find good region sets that fit the spec
  archplan probe --country <CC>     Measure real latency from this machine to every AWS region
  archplan draft "<description>"    Draft a spec from plain English (needs a language model; see README)
  archplan validate [path]          Check measurement files (default: data/measurements/) before contributing
  archplan --help

Options:
  --json               Print machine-readable JSON instead of text (check, plan)
  --max-regions <n>    For plan: most regions to combine (2-5, default 4)
  --country <CC>       For probe: the two-letter code of the country you are in, such as US
  --method <m>         For probe: icmp (ping AWS's sample addresses, default) or tcp (time a TCP connection)
  --samples <n>        For probe: pings or connections per address/region (3-50, default 5)
  --out <file>         For probe and draft: write the result to a new file instead of printing it
`;

function fail(message: string): never {
  console.error(`error: ${message}`);
  process.exit(1);
}

interface ProbeValues {
  country?: string;
  samples?: string;
  out?: string;
  method?: string;
}

async function runProbe(values: ProbeValues): Promise<void> {
  const ds = loadDataset();
  const country = values.country?.toUpperCase();
  if (!country || !ds.countryByCode.has(country)) {
    return fail(`probe needs --country with a two-letter code from the supported list, for example --country US`);
  }
  const method = values.method ?? "icmp";
  if (method !== "icmp" && method !== "tcp") return fail('--method must be "icmp" or "tcp"');
  const samples = values.samples === undefined ? 5 : Number(values.samples);
  if (!Number.isInteger(samples) || samples < 3 || samples > 50) {
    return fail("--samples must be a whole number from 3 to 50");
  }

  console.error(
    `Measuring from ${country} to ${ds.regions.length} regions using ${method === "icmp" ? "ping" : "TCP connections"} ` +
      `(${samples} per ${method === "icmp" ? "address" : "region"}). This takes a few minutes; it is deliberately gentle on AWS.`,
  );
  const onRegion = (id: string, r: { rttMs: number } | { error: string }): void =>
    console.error(`  ${id.padEnd(15)} ${"rttMs" in r ? `${r.rttMs} ms` : `skipped (${r.error})`}`);
  const result =
    method === "icmp"
      ? await probeRegionsIcmp(ds, country, { samples, onRegion })
      : await probeRegions(ds, country, { samples, onRegion });
  if (result.rows.length === 0) {
    return fail("no region could be reached. Check your internet connection or firewall.");
  }

  const csv = formatMeasurements(result.rows);
  if (values.out) {
    try {
      writeFileSync(values.out, csv, { flag: "wx" }); // refuse to overwrite an existing file
    } catch {
      return fail(`cannot create "${values.out}" (does it already exist?)`);
    }
    console.error(`\nWrote ${result.rows.length} rows to ${values.out}`);
  } else {
    process.stdout.write(csv);
  }
  console.error(
    "\nThese numbers come from this machine and its connection only. To contribute them, save the output as\n" +
      `data/measurements/${country}-<today's date>.csv, then run "archplan validate". See CONTRIBUTING.md.`,
  );
}

/** Describe a business in words; the model proposes a spec and the strict parser validates it. */
async function runDraft(description: string, out: string | undefined): Promise<void> {
  const ds = loadDataset();
  try {
    const complete = httpComplete(llmConfigFromEnv(process.env));
    console.error("Sending your description (and only that) to the model endpoint you configured...");
    const result = await draftSpec(ds, description, complete);
    const text = renderDraft(result);
    if (out) {
      try {
        writeFileSync(out, text, { flag: "wx" });
      } catch {
        return fail(`cannot create "${out}" (does it already exist?)`);
      }
      console.error(`Wrote ${out}. Review it, then run: archplan plan ${out}`);
    } else {
      process.stdout.write(text);
    }
  } catch (e) {
    if (e instanceof DraftError) return fail(e.message);
    throw e;
  }
}

/** Strict check of measurement files: format, then plausibility. Exits with 1 if any error is found. */
function runValidate(path: string | undefined): void {
  const ds = loadDataset();
  const known = {
    countries: new Set(ds.countries.map((c) => c.code)),
    regions: new Set(ds.regions.map((r) => r.id)),
  };
  let files;
  try {
    if (path === undefined) {
      files = loadMeasurementFiles(measurementsDir(), known);
    } else if (lstatSync(path).isDirectory()) {
      files = loadMeasurementFiles(path, known);
    } else {
      files = [{ name: basename(path), rows: parseMeasurements(readFileSync(path, "utf8"), known, basename(path)) }];
    }
  } catch (e) {
    if (e instanceof MeasurementError) return fail(e.message);
    return fail(`cannot read "${path ?? measurementsDir()}": ${(e as Error).message}`);
  }

  const today = new Date().toISOString().slice(0, 10);
  const findings = validateMeasurements(ds, files, today);
  for (const f of findings) console.log(`${f.level === "error" ? "error  " : "warning"} ${f.file} row ${f.row}: ${f.message}`);
  const errors = findings.filter((f) => f.level === "error").length;
  const warnings = findings.length - errors;
  console.log(`${findings.length === 0 ? "OK. " : ""}${errors} error(s), ${warnings} warning(s). ${coverageSummary(files, ds)}`);
  process.exitCode = errors > 0 ? 1 : 0;
}

async function main(): Promise<void> {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h" },
        json: { type: "boolean" },
        "max-regions": { type: "string" },
        country: { type: "string" },
        samples: { type: "string" },
        out: { type: "string" },
        method: { type: "string" },
      },
    });
  } catch (e) {
    return fail(`${(e as Error).message}\n\n${HELP}`);
  }

  const [command, file] = parsed.positionals;
  if (parsed.values.help || !command) {
    console.log(HELP);
    return;
  }

  if (command === "probe") {
    if (parsed.positionals.length !== 1) return fail(`"probe" takes no file. Use --country\n\n${HELP}`);
    const probeValues: ProbeValues = {};
    if (parsed.values.method !== undefined) probeValues.method = parsed.values.method;
    if (parsed.values.country !== undefined) probeValues.country = parsed.values.country;
    if (parsed.values.samples !== undefined) probeValues.samples = parsed.values.samples;
    if (parsed.values.out !== undefined) probeValues.out = parsed.values.out;
    await runProbe(probeValues);
    return;
  }

  if (command === "draft") {
    if (parsed.positionals.length !== 2 || file === undefined) return fail(`"draft" needs a description in quotes\n\n${HELP}`);
    await runDraft(file, parsed.values.out);
    return;
  }

  if (command === "validate") {
    if (parsed.positionals.length > 2) return fail(`"validate" takes at most one path\n\n${HELP}`);
    runValidate(file);
    return;
  }

  if ((command !== "check" && command !== "plan") || !file || parsed.positionals.length > 2) {
    return fail(`expected "check <spec.yaml>", "plan <spec.yaml>", "probe --country XX", "draft \"...\"" or "validate [path]"\n\n${HELP}`);
  }

  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return fail(`cannot read "${file}"`);
  }

  const ds = loadDataset();
  let spec;
  try {
    spec = parseSpec(text, ds);
  } catch (e) {
    if (e instanceof SpecError) return fail(`${file}: ${e.message}`);
    throw e;
  }

  if (command === "check") {
    if (!spec.design) return fail(`${file}: "check" needs a design: section with regions. Use "plan" to find one.`);
    const analysis = analyze(ds, spec, spec.design);
    console.log(parsed.values.json ? JSON.stringify(analysis, null, 2) : renderAnalysis(spec, analysis));
    // Non-zero exit lets this run in CI: fail when a rule is broken or the budget is exceeded.
    const broken =
      analysis.normal.violations.length > 0 ||
      analysis.failures.some((f) => f.scenario.violations.length > 0) ||
      !analysis.withinBudget;
    process.exitCode = broken ? 2 : 0;
    return;
  }

  const rawMax = parsed.values["max-regions"];
  const maxRegions = rawMax === undefined ? 4 : Number(rawMax);
  if (!Number.isInteger(maxRegions) || maxRegions < 2 || maxRegions > 5) {
    return fail("--max-regions must be a whole number from 2 to 5");
  }
  const result = plan(ds, spec, maxRegions);
  console.log(parsed.values.json ? JSON.stringify(result, null, 2) : renderPlan(spec, result));
  process.exitCode = result.options.length > 0 ? 0 : 2;
}

main().catch((e: unknown) => {
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
