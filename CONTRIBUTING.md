# Contributing to archplan

Thank you for helping. The most useful thing you can add is **real latency measurements from your
country**. It takes about five minutes.

> **Licensing.** Code is under CPAL-1.0, and measurement data is under
> CC BY 4.0 (see the README). Every pull request asks you to sign the short [CLA](CLA.md) once.

## Contribute measurements

You need Node.js 20 or newer and the `ping` command (it is built into Windows, macOS and Linux).

1. **Get the code and install it**
   ```bash
   git clone <repository-url>
   cd archplan
   npm install
   npm run build
   ```
2. **Measure.** Run this from a normal home or office connection in the country you are measuring,
   with any VPN turned off:
   ```bash
   node dist/cli.js probe --country IN --out data/measurements/IN-2026-12-05.csv
   ```
   Use your own two-letter country code and today's date in the file name. It takes a few minutes and
   is deliberately gentle on the servers it pings.
3. **Check it:**
   ```bash
   npm run validate-data
   ```
   Fix anything it reports as an error.
4. **Open a pull request** that adds only that one file.

### Rules for data

- **Only real measurements.** Never invent, estimate, edit or round numbers by hand. Rows are
  checked for impossible values, but a human reviews every file.
- **One file per contribution,** named `COUNTRY-YYYY-MM-DD.csv`. Do not edit other people's files.
- **Measure where you actually are.** The country code must be the country you ran it in.
- **No private details.** Files contain a country, a region, a number, a sample count, a date and a
  source label. Do not add IP addresses, names, ISPs or addresses.
- **You license your data under CC BY 4.0.** By opening the pull request you agree that your file is
  shared under that license, credited to "archplan contributors".
- **Know what is shared.** The country you measured from becomes public in the repository's history.
- Repeating a measurement later (a different day or network) is welcome. Several files for the same
  path are combined with a weighted median, so one odd result cannot move the answer.

### What the checks do

`npm run validate-data` (and the automatic check on every pull request) rejects:

- a wrong header, unknown country or region, bad number, bad date, or too many columns
- fewer than 3 samples, or a date in the future
- a time faster than the speed of light allows for that distance
- an exact copy of a row that already exists

It warns, for a human to look at, about values very far from the distance estimate and rows far from
the other rows for the same path.

## Contribute code

- **Contributor agreement.** The project may be offered under other licenses in the future, so code contributions
  need a signed contributor license agreement ([CLA.md](CLA.md)) that lets the maintainer relicense
  them. A check on every pull request (data files too) asks you to sign once by commenting on it.
- Install, then run `npm test` and `npm run typecheck` before opening a pull request.
- Keep the checker (`src/engine.ts`, `src/planner.ts`) deterministic: no network calls and no AI in
  the code that produces the numbers. That is what makes results traceable.
- Add a test with every change. Look at `test/` for the style.
- Residency rules in `data/rules.json` are simplified and are not legal advice. If you change one,
  say where the rule comes from.

## Reporting a bug

Open an issue with the spec file (remove anything private), the command you ran, and the output.
