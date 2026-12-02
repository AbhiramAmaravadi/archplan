/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { connect } from "node:net";
import { performance } from "node:perf_hooks";
import { isIPv4 } from "./data.js";
import type { Measurement } from "./measurements.js";
import type { Dataset } from "./types.js";

/** Measures one connection to host:port and returns how long it took, in ms. */
export type ConnectFn = (host: string, port: number, timeoutMs: number) => Promise<number>;

export const PROBE_SOURCE = "archplan-probe/tcp-connect";

/**
 * Time for a TCP handshake to complete, which is one network round trip.
 * The name is looked up first so DNS time is not counted.
 */
export const tcpConnectMs: ConnectFn = async (host, port, timeoutMs) => {
  const { address } = await lookup(host);
  return new Promise<number>((resolve, reject) => {
    const start = performance.now();
    const socket = connect({ host: address, port });
    const done = (fn: () => void): void => {
      socket.destroy();
      fn();
    };
    socket.setTimeout(timeoutMs, () => done(() => reject(new Error("timed out"))));
    socket.once("error", (e) => done(() => reject(e)));
    socket.once("connect", () => {
      const elapsed = performance.now() - start;
      done(() => resolve(elapsed));
    });
  });
};

export function median(values: number[]): number {
  if (values.length === 0) throw new Error("median of nothing");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Public regional endpoint used as a stand-in for "a server in that region". */
export const endpointFor = (regionId: string): string => `dynamodb.${regionId}.amazonaws.com`;

export interface ProbeOptions {
  samples: number;
  timeoutMs?: number;
  connectFn?: ConnectFn;
  /** Called after each region so the CLI can show progress. */
  onRegion?: (regionId: string, result: { rttMs: number } | { error: string }) => void;
  /** Date written into each row, as YYYY-MM-DD. Defaults to today (UTC). */
  today?: string;
}

export interface ProbeResult {
  rows: Measurement[];
  skipped: { region: string; reason: string }[];
}

/**
 * Measures latency from this machine to every AWS region and returns rows for `country`
 * (the country this machine is in). Regions are measured one at a time so they don't disturb each other.
 * Each region gets one untimed warm-up connection, then `samples` timed ones; the median is kept.
 */
export async function probeRegions(ds: Dataset, country: string, opts: ProbeOptions): Promise<ProbeResult> {
  if (!ds.countryByCode.has(country)) throw new Error(`unknown country "${country}"`);
  if (!Number.isInteger(opts.samples) || opts.samples < 3 || opts.samples > 50) {
    throw new Error("samples must be a whole number from 3 to 50");
  }
  const connectFn = opts.connectFn ?? tcpConnectMs;
  const timeoutMs = opts.timeoutMs ?? 4000;
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const needed = Math.ceil(opts.samples / 2);

  const rows: Measurement[] = [];
  const skipped: { region: string; reason: string }[] = [];

  for (const region of ds.regions.filter((r) => r.provider === "aws")) {
    const host = endpointFor(region.id);
    const times: number[] = [];
    let lastError = "no response";
    try {
      await connectFn(host, 443, timeoutMs); // warm-up, not counted
    } catch (e) {
      lastError = (e as Error).message;
    }
    for (let i = 0; i < opts.samples; i++) {
      try {
        times.push(await connectFn(host, 443, timeoutMs));
      } catch (e) {
        lastError = (e as Error).message;
      }
    }
    if (times.length < needed) {
      skipped.push({ region: region.id, reason: lastError });
      opts.onRegion?.(region.id, { error: lastError });
      continue;
    }
    const rttMs = Math.max(0.1, Math.round(median(times) * 10) / 10);
    rows.push({ country, region: region.id, rttMs, samples: times.length, date: today, source: PROBE_SOURCE });
    opts.onRegion?.(region.id, { rttMs });
  }
  return { rows, skipped };
}

// ---------------------------------------------------------------------------------------------
// ICMP ping against AWS's published sample addresses (data/aws-reachability.json)
// ---------------------------------------------------------------------------------------------

/** Sends `count` pings and returns the round-trip time of each reply, in ms. Lost pings are simply missing. */
export type PingFn = (ip: string, count: number, timeoutMs: number) => Promise<number[]>;

export const ICMP_SOURCE = "archplan-probe/icmp-aws-reachability";

/**
 * Reads reply times out of the output of the system `ping` command.
 * Works for the English output of Linux, macOS and Windows ("time=12.3 ms", "time=23ms", "time<1ms").
 * Lines without a time (timeouts, "destination unreachable") are ignored.
 */
export function parsePingTimes(output: string): number[] {
  const times: number[] = [];
  for (const m of output.matchAll(/time\s*([=<])\s*([\d.]+)\s*ms/gi)) {
    const value = Number(m[2]);
    if (!Number.isFinite(value)) continue;
    times.push(m[1] === "<" ? value / 2 : value); // "<1ms" means under one millisecond
  }
  return times;
}

/** Runs the operating system's own `ping`. No shell is involved, and the address is checked first. */
export const systemPing: PingFn = (ip, count, timeoutMs) =>
  new Promise((resolve, reject) => {
    if (!isIPv4(ip)) {
      reject(new Error(`refusing to ping "${ip}": not an IPv4 address`));
      return;
    }
    const args =
      process.platform === "win32"
        ? ["-n", String(count), "-w", String(timeoutMs), ip]
        : process.platform === "darwin"
          ? ["-c", String(count), "-W", String(timeoutMs), ip]
          : ["-c", String(count), "-W", String(Math.ceil(timeoutMs / 1000)), ip];
    execFile(
      "ping",
      args,
      { timeout: count * (timeoutMs + 1000) + 2000, windowsHide: true },
      (error, stdout) => {
        if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
          reject(new Error("the ping command was not found on this machine"));
          return;
        }
        // ping exits with an error when some or all replies are lost; the replies we did get are still in stdout.
        resolve(parsePingTimes(String(stdout ?? "")));
      },
    );
  });

export interface IcmpProbeOptions {
  /** Pings sent to each address. */
  samples: number;
  /** Stop after this many addresses have answered for a region. */
  wantAddresses?: number;
  /** Try at most this many addresses per region. */
  maxAddresses?: number;
  timeoutMs?: number;
  ping?: PingFn;
  onRegion?: ProbeOptions["onRegion"];
  today?: string;
}

/**
 * Measures latency from this machine to each region by pinging AWS's sample addresses, one at a time
 * (AWS asks for gentle, infrequent use of these). Silent addresses are skipped. The median of all
 * replies from the addresses that answered is kept.
 */
export async function probeRegionsIcmp(ds: Dataset, country: string, opts: IcmpProbeOptions): Promise<ProbeResult> {
  if (!ds.countryByCode.has(country)) throw new Error(`unknown country "${country}"`);
  if (!Number.isInteger(opts.samples) || opts.samples < 3 || opts.samples > 50) {
    throw new Error("samples must be a whole number from 3 to 50");
  }
  const ping = opts.ping ?? systemPing;
  const timeoutMs = opts.timeoutMs ?? 2000;
  const want = opts.wantAddresses ?? 2;
  const maxTry = opts.maxAddresses ?? 5;
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const needed = Math.ceil(opts.samples / 2);

  const rows: Measurement[] = [];
  const skipped: { region: string; reason: string }[] = [];

  for (const region of ds.regions.filter((r) => r.provider === "aws")) {
    const candidates = (ds.reachability[region.id] ?? []).slice(0, maxTry);
    if (candidates.length === 0) {
      skipped.push({ region: region.id, reason: "no sample addresses in data/aws-reachability.json" });
      opts.onRegion?.(region.id, { error: "no sample addresses" });
      continue;
    }
    const times: number[] = [];
    let answered = 0;
    for (const ip of candidates) {
      const replies = await ping(ip, opts.samples, timeoutMs);
      if (replies.length >= needed) {
        times.push(...replies);
        answered++;
        if (answered >= want) break;
      }
    }
    if (answered === 0) {
      const reason = `none of ${candidates.length} sample addresses answered pings`;
      skipped.push({ region: region.id, reason });
      opts.onRegion?.(region.id, { error: reason });
      continue;
    }
    const rttMs = Math.max(0.1, Math.round(median(times) * 10) / 10);
    rows.push({ country, region: region.id, rttMs, samples: times.length, date: today, source: ICMP_SOURCE });
    opts.onRegion?.(region.id, { rttMs });
  }
  return { rows, skipped };
}
