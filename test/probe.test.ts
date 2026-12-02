/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { loadDataset } from "../src/data.js";
import {
  endpointFor,
  median,
  parsePingTimes,
  probeRegions,
  probeRegionsIcmp,
  systemPing,
  tcpConnectMs,
  type ConnectFn,
  type PingFn,
} from "../src/probe.js";

const ds = loadDataset();
const awsRegions = ds.regions.filter((r) => r.provider === "aws");

test("median handles odd, even and unsorted input", () => {
  assert.equal(median([5, 1, 3]), 3);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.throws(() => median([]));
});

test("endpoint names follow the regional pattern", () => {
  assert.equal(endpointFor("eu-central-1"), "dynamodb.eu-central-1.amazonaws.com");
});

test("tcpConnectMs measures a real local connection and fails on a closed port", async () => {
  const server = createServer((s) => s.destroy());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const ms = await tcpConnectMs("127.0.0.1", port, 2000);
    assert.ok(ms >= 0 && ms < 2000, `got ${ms}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await assert.rejects(tcpConnectMs("127.0.0.1", port, 500)); // server is closed now
});

test("probeRegions keeps the median and ignores the warm-up connection", async () => {
  const calls = new Map<string, number>();
  // First call per host (warm-up) is 999 ms and must not count; then 10, 50, 30 -> median 30.
  const connectFn: ConnectFn = async (host) => {
    const n = (calls.get(host) ?? 0) + 1;
    calls.set(host, n);
    return [999, 10, 50, 30][n - 1] ?? 30;
  };
  const result = await probeRegions(ds, "IN", { samples: 3, connectFn, today: "2026-12-01" });
  assert.equal(result.rows.length, awsRegions.length);
  assert.equal(result.skipped.length, 0);
  const row = result.rows[0]!;
  assert.equal(row.rttMs, 30);
  assert.equal(row.samples, 3);
  assert.equal(row.country, "IN");
  assert.equal(row.date, "2026-12-01");
});

test("regions that mostly fail are skipped, not recorded", async () => {
  const connectFn: ConnectFn = async (host) => {
    if (host.includes("sa-east-1")) throw new Error("timed out");
    return 20;
  };
  const result = await probeRegions(ds, "US", { samples: 3, connectFn });
  assert.deepEqual(result.skipped, [{ region: "sa-east-1", reason: "timed out" }]);
  assert.ok(!result.rows.some((r) => r.region === "sa-east-1"));
  assert.equal(result.rows.length, awsRegions.length - 1);
});

test("a region needs at least half its samples to count", async () => {
  let n = 0;
  // Per region: warm-up ok, then 3 samples where only 1 succeeds -> below the 2 needed.
  const connectFn: ConnectFn = async () => {
    n++;
    if (n % 4 === 2) return 10;
    if (n % 4 === 1) return 10; // warm-up
    throw new Error("reset");
  };
  const result = await probeRegions(ds, "US", { samples: 3, connectFn });
  assert.equal(result.rows.length, 0);
});

test("probeRegions validates its input", async () => {
  await assert.rejects(probeRegions(ds, "ZZ", { samples: 5 }), /unknown country/);
  await assert.rejects(probeRegions(ds, "US", { samples: 1 }), /samples/);
  await assert.rejects(probeRegions(ds, "US", { samples: 500 }), /samples/);
});

// ---- ICMP probe ------------------------------------------------------------------------------


test("parsePingTimes reads Linux, macOS and Windows output", () => {
  const linux = "64 bytes from 34.192.0.54: icmp_seq=1 ttl=52 time=12.3 ms\n64 bytes from 34.192.0.54: icmp_seq=2 ttl=52 time=14 ms";
  const mac = "64 bytes from 1.2.3.4: icmp_seq=0 ttl=52 time=101.234 ms";
  const windows =
    "Reply from 34.192.0.54: bytes=32 time=23ms TTL=52\r\nReply from 34.192.0.54: bytes=32 time<1ms TTL=52\r\nRequest timed out.";
  assert.deepEqual(parsePingTimes(linux), [12.3, 14]);
  assert.deepEqual(parsePingTimes(mac), [101.234]);
  assert.deepEqual(parsePingTimes(windows), [23, 0.5]);
});

test("parsePingTimes ignores replies without a time (timeouts, unreachable)", () => {
  assert.deepEqual(parsePingTimes("Request timed out.\nReply from 10.0.0.1: Destination host unreachable."), []);
  assert.deepEqual(parsePingTimes(""), []);
});

test("systemPing refuses anything that is not a plain IPv4 address", async () => {
  await assert.rejects(systemPing("1.2.3.4; rm -rf /", 3, 1000), /not an IPv4/);
  await assert.rejects(systemPing("example.com", 3, 1000), /not an IPv4/);
  await assert.rejects(systemPing("999.1.1.1", 3, 1000), /not an IPv4/);
  await assert.rejects(systemPing("-c 9999 1.1.1.1", 3, 1000), /not an IPv4/);
});

test("bundled reachability data has valid addresses for every AWS region", () => {
  for (const r of awsRegions) {
    const ips = ds.reachability[r.id] ?? [];
    assert.ok(ips.length > 0, `${r.id} has no sample addresses`);
    for (const ip of ips) {
      assert.ok(!ip.endsWith(".0") && !ip.endsWith(".255"), `${ip} looks like a network or broadcast address`);
    }
  }
});

test("ICMP probe skips silent addresses and uses the median of the ones that answer", async () => {
  const calls: string[] = [];
  const first = (ds.reachability["eu-central-1"] ?? [])[0]!;
  const ping: PingFn = async (ip) => {
    calls.push(ip);
    if (ip === first) return []; // silent address
    return [10, 30, 20, 40, 50];
  };
  const result = await probeRegionsIcmp(ds, "IN", { samples: 5, ping, today: "2026-12-01" });
  const row = result.rows.find((r) => r.region === "eu-central-1")!;
  assert.equal(row.rttMs, 30);
  assert.equal(row.country, "IN");
  assert.match(row.source, /icmp/);
  assert.ok(calls.includes(first), "the silent address was tried");
  // at most 2 answering addresses are used per region (10 replies), then it stops
  assert.equal(row.samples, 10);
});

test("ICMP probe reports a region as skipped when no address answers", async () => {
  const ping: PingFn = async (ip) => ((ds.reachability["sa-east-1"] ?? []).includes(ip) ? [] : [20, 20, 20]);
  const result = await probeRegionsIcmp(ds, "US", { samples: 3, ping });
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0]!.region, "sa-east-1");
  assert.match(result.skipped[0]!.reason, /answered pings/);
});

test("ICMP probe is gentle: it never tries more than maxAddresses per region", async () => {
  let calls = 0;
  const ping: PingFn = async () => {
    calls++;
    return [];
  };
  await probeRegionsIcmp(ds, "US", { samples: 3, ping, maxAddresses: 2 });
  assert.ok(calls <= awsRegions.length * 2, `made ${calls} ping calls`);
});
