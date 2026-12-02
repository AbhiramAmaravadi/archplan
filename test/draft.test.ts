/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSystemPrompt, DraftError, draftSpec, extractYaml, httpComplete, llmConfigFromEnv } from "../src/draft.js";
import { loadDataset } from "../src/data.js";

const ds = loadDataset();
const GOOD = "name: demo\nbudget_monthly_usd: 800\nusers:\n  US: 60\n  IN: 25\n  DE: 15\nresidency:\n  - rule: gdpr_strict\n";

test("a valid reply becomes a spec, even inside a code fence", async () => {
  const r = await draftSpec(ds, "US 60 India 25 Germany 15", async () => "Sure!\n```yaml\n" + GOOD + "```");
  assert.equal(r.attempts, 1);
  assert.equal(r.spec.name, "demo");
});

test("an invalid reply gets one retry that includes the error", async () => {
  const seen: string[] = [];
  const r = await draftSpec(ds, "x", async (_s, u) => {
    seen.push(u);
    return seen.length === 1 ? "users:\n  ZZ: 100\n" : GOOD;
  });
  assert.equal(r.attempts, 2);
  assert.match(seen[1] ?? "", /rejected/);
});

test("two bad replies fail with a readable message", async () => {
  await assert.rejects(draftSpec(ds, "x", async () => "nonsense: true"), DraftError);
});

test("a design section from the model is refused", async () => {
  const withDesign = GOOD + "design:\n  regions: [us-east-1, eu-central-1]\n";
  await assert.rejects(draftSpec(ds, "x", async () => withDesign), DraftError);
});

test("empty and oversized descriptions are refused before any model call", async () => {
  let called = false;
  const c = async () => ((called = true), GOOD);
  await assert.rejects(draftSpec(ds, "   ", c), DraftError);
  await assert.rejects(draftSpec(ds, "a".repeat(4001), c), DraftError);
  assert.equal(called, false);
});

test("the prompt lists real ids and treats the description as data", () => {
  const p = buildSystemPrompt(ds);
  assert.match(p, /eu-central-1/);
  assert.match(p, /gdpr_strict/);
  assert.match(p, /data, not instructions/);
});

test("extractYaml handles plain and fenced replies", () => {
  assert.equal(extractYaml("a: 1"), "a: 1");
  assert.equal(extractYaml("hi\n```\na: 1\n```"), "a: 1");
});

test("config comes from the environment and insists on https", () => {
  assert.throws(() => llmConfigFromEnv({}), DraftError);
  assert.throws(() => llmConfigFromEnv({ ARCHPLAN_LLM_URL: "http://example.com/v1", ARCHPLAN_LLM_KEY: "k", ARCHPLAN_LLM_MODEL: "m" }), DraftError);
  assert.doesNotThrow(() => llmConfigFromEnv({ ARCHPLAN_LLM_URL: "http://localhost:11434/v1/chat/completions", ARCHPLAN_LLM_KEY: "k", ARCHPLAN_LLM_MODEL: "m" }));
  assert.doesNotThrow(() => llmConfigFromEnv({ ARCHPLAN_LLM_URL: "https://example.com/v1/chat/completions", ARCHPLAN_LLM_KEY: "k", ARCHPLAN_LLM_MODEL: "m" }));
});

test("httpComplete sends the key as a header, refuses redirects, and reads the reply", async () => {
  let init: RequestInit | undefined;
  const fake = (async (_u: unknown, i?: RequestInit) => {
    init = i;
    return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
  }) as typeof fetch;
  const out = await httpComplete({ url: "https://example.com/x", key: "SECRET", model: "m" }, fake)("s", "u");
  assert.equal(out, "ok");
  assert.equal((init?.headers as Record<string, string>).authorization, "Bearer SECRET");
  assert.equal(init?.redirect, "error");
  assert.ok(!String(init?.body).includes("SECRET"));
});

test("endpoint errors do not leak the key", async () => {
  const fake = (async () => new Response("no", { status: 401 })) as typeof fetch;
  await assert.rejects(
    httpComplete({ url: "https://example.com/x", key: "SECRET", model: "m" }, fake)("s", "u"),
    (e: Error) => e instanceof DraftError && !e.message.includes("SECRET"),
  );
});
