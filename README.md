# archplan

Plan where your servers should live around the world, then check the plan.

You describe where your users are, your budget, and any data-residency rules. archplan finds region
setups that fit, and for any setup it reports latency, cost, and what happens to latency and
**data residency when a region fails**.

That last check is the point. A setup can be compliant on a normal day and still send German users'
data to the US the moment Frankfurt goes down. archplan shows that before it happens.

> **Status: early prototype (v0.1).** Read [How accurate is it?](#how-accurate-is-it) before trusting
> any number.

## Quick start

Requires Node.js 20 or newer.

```bash
npm install
npm run build

# Check a design you already have in mind
node dist/cli.js check examples/expansion.yaml

# Let archplan search for designs that fit
node dist/cli.js plan examples/expansion.yaml
```

During development you can skip the build: `npm start -- check examples/expansion.yaml`.

## What it looks like

```
If eu-central-1 fails: p95 104 ms, 100% of users within target
  FAIL residency:
    - Germany users' data would be stored in N. Virginia (US), which the residency rules do not allow
  Fix: Add eu-north-1 (Stockholm), about +$184/mo, so a compliant region is always left. Then set routing to "compliant".
```

## The spec file

```yaml
name: Global SaaS expansion
budget_monthly_usd: 800
latency_target_ms: 150          # optional, default 150

users:                          # share of users per country (any numbers, normalised)
  US: 60
  IN: 25
  DE: 15

residency:                      # where each group's data may live
  - rule: gdpr_strict           # a built-in rule from data/rules.json
  - users_in: [IN]              # or write your own
    allowed_data_in: [IN]

candidates: [us-east-1, eu-central-1, eu-west-1, ap-south-1]   # optional: limit `plan` to these

design:                         # needed for `check`
  regions: [us-east-1, eu-central-1, ap-south-1]
  routing: nearest              # nearest = simple failover; compliant = prefer allowed regions
```

Unknown keys, unknown countries and unknown regions are rejected with a clear message, so a typo
never silently changes the result.

## Commands

| Command | What it does |
| --- | --- |
| `archplan check <spec>` | Checks the `design:` in the spec: normal operation, then the loss of each single region. |
| `archplan plan <spec>` | Tries every combination of up to 4 regions and ranks the ones that fit the budget, obey the residency rules and survive any single failure. |
| `archplan probe --country XX` | Measures real latency from this machine to every AWS region and prints rows for `data/measurements/`. Options: `--method icmp\|tcp`, `--samples`, `--out`. See [Real measurements](#real-measurements). |
| `archplan draft "<description>"` | Turns a plain-English description into a spec file. A language model only proposes it; the strict spec parser validates it and the checker produces every number. See [Drafting a spec](#drafting-a-spec). |
| `archplan validate [path]` | Strict check of measurement files (default `data/measurements/`): format, speed-of-light limit, duplicates, outliers. Exits 1 on any error. |
| `--json` | Machine-readable output (`check`, `plan`). |
| `--max-regions <2-5>` | For `plan`: the most regions to combine. |

`check` exits with code 2 when a residency rule is broken or the budget is exceeded, so you can run
it in CI. `plan` exits with 2 when nothing fits.

## Drafting a spec

```
archplan draft "B2B app, 60% US, 25% India, 15% Germany, budget $800/month, EU data must stay in the EU" --out my-spec.yaml
archplan plan my-spec.yaml
```

`draft` needs a language model that speaks the common chat-completions API (a hosted one or a local one).
Set three environment variables in your shell. Never put the key in a file in this repo:

- `ARCHPLAN_LLM_URL`: the chat completions endpoint (https, or http only for localhost)
- `ARCHPLAN_LLM_KEY`: your key
- `ARCHPLAN_LLM_MODEL`: the model name

Only your description is sent. The model may only use real country codes, regions and rule ids; if its
answer fails validation it gets one retry. Always review the drafted file: it is a starting point.

## How it works

1. **The checker is plain code, not AI.** Latency, cost and residency come from deterministic
   functions over data files, so every number can be traced and reproduced (`src/engine.ts`).
2. **The planner searches, it doesn't guess.** It evaluates every region combination
   (`src/planner.ts`), so a result means a design really passed the checks.
3. **Planned next:** an AI step that turns a plain-English description into a spec and proposes
   designs. The AI only suggests; the checker above decides.

## Real measurements

By default latency is an estimate from distance. Every report labels each path as **measured** or
**estimated**, and ends with a line like `Latency data: 1 of 3 paths measured`, so you always know
how much to trust it.

To replace estimates with real numbers:

1. Run the probe on a machine in the country you want to measure:
   ```bash
   node dist/cli.js probe --country IN
   ```
   By default it pings sample addresses that AWS lists for each region on its
   [EC2 reachability page](http://ec2-reachability.amazonaws.com/) (saved in
   `data/aws-reachability.json`), one at a time and only a few per region, because AWS asks for
   gentle use. Addresses that don't answer are skipped. It keeps the median reply time and prints
   rows like `IN,eu-central-1,128.4,10,2026-12-01,archplan-probe/icmp-aws-reachability`.
   It uses your computer's own `ping` command, so it needs `ping` to be available and works with
   English-language output. If pings are blocked on your network, use `--method tcp`, which times
   TCP connections to each region's public endpoint instead.
2. Save the output as its own file, `data/measurements/IN-2026-12-05.csv` (country, then date), and run `npm run validate-data`.
3. Run `check` or `plan` again. Those paths now say `measured`.

The file is validated on load, and a bad row stops the program with its line number. Several
measurements of the same path are combined with a weighted median, so one bad row cannot move the result. Never add made-up numbers.

**Limits of the probe:** it measures from one machine on one connection (Wi-Fi, a VPN or a busy
network all change the result). AWS describes its reachability addresses as shared endpoints for
basic connectivity checks, not for benchmarking, and a ping is not the same as application latency
(it leaves out TLS, DNS and server time). It is a way to crowdsource a first real dataset, not a survey. A larger source such as
[RIPE Atlas](https://atlas.ripe.net) measures from thousands of probes and would be the next step.

## How accurate is it?

Be careful here. This is a prototype and several inputs are rough on purpose:

- **Latency is an estimate** unless a path is marked `measured`. The model is
  `6 ms + 0.015 ms per km` of great-circle distance, and real routes differ. See
  [Real measurements](#real-measurements).
- **Each country is one point** near its population centre. Big countries have users spread out.
- **Prices are illustrative placeholders**, not live prices. They are a reference stack scaled by a
  per-region index (`data/prices.json`).
- **Residency rules are simplified** and are **not legal advice**. For example `gdpr_strict` keeps
  EU data in the EU, while real GDPR also allows transfers under adequacy decisions or standard
  contractual clauses. Have a lawyer confirm any rule you rely on.
- **Only AWS regions** are included so far.

Improving this data is the most valuable contribution: see `data/`.

## Project layout

```
data/       regions, countries, latency model, measurements/ (one CSV per contribution), aws-reachability.json, prices, residency rules
examples/   sample specs
src/        spec parsing, engine, analysis, planner, measurements, probe, report, CLI
test/       node:test suite (npm test)
```

## Development

```bash
npm test          # run the tests
npm run typecheck # type-check without building
```

## Contributing

The most useful contribution is **real latency measurements from your country**: one command and
one small file. See [CONTRIBUTING.md](CONTRIBUTING.md). Bug reports, new regions and corrections to the
residency rules are welcome too.

## License

**Code:** [Common Public Attribution License 1.0](LICENSE) (`CPAL-1.0`). In plain words: you may use,
modify and run it, including in a commercial product or service, but you must keep the copyright
notices, show the attribution notice from `LICENSE` (Exhibit B: "Powered by archplan" with a link)
where your product's users can see it, and share your changes to the covered files under the same
license. Running it as a network service counts as distributing it.

**Measurement data** (`data/`): [CC BY 4.0](DATA-LICENSE). Use it freely, including commercially, as
long as you credit "archplan contributors" and link to this repository.

This is a plain-language summary, not legal advice. The license texts are what count.
