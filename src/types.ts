/*
 * The contents of this file are subject to the Common Public Attribution License Version 1.0 (the "License"); you may not use this file except in compliance with the License. You may obtain a copy of the License at https://github.com/AbhiramAmaravadi/archplan/blob/main/LICENSE. The License is based on the Mozilla Public License Version 1.1 but Sections 14 and 15 have been added to cover use of software over a computer network and provide for limited attribution for the Original Developer. In addition, Exhibit A has been modified to be consistent with Exhibit B.
 * Software distributed under the License is distributed on an "AS IS" basis, WITHOUT WARRANTY OF ANY KIND, either express or implied. See the License for the specific language governing rights and limitations under the License.
 * The Original Code is archplan.
 * The Original Developer is the Initial Developer. The Initial Developer of the Original Code is Abhiram Amaravadi. All portions of the code written by Abhiram Amaravadi are Copyright (c) 2026 Abhiram Amaravadi. All Rights Reserved.
 * Alternatively, the contents of this file may be used under the terms of the archplan Commercial License, in which case the provisions of that license are applicable instead of those above.
 */
export type Routing = "nearest" | "compliant";

export interface Region {
  id: string;
  provider: string;
  name: string;
  country: string;
  jurisdiction: string;
  lat: number;
  lon: number;
}

export interface Country {
  code: string;
  name: string;
  jurisdiction: string;
  lat: number;
  lon: number;
}

export interface LatencyModel {
  baseMs: number;
  msPerKm: number;
  /** Measured values. Key is "COUNTRY|region-id". Always wins over the model. */
  overrides: Record<string, number>;
}

export interface Rule {
  id: string;
  name: string;
  usersIn: string[];
  allowedDataIn: string[];
  note: string;
}

export interface Dataset {
  regions: Region[];
  countries: Country[];
  latency: LatencyModel;
  rules: Rule[];
  referenceStackMonthlyUsd: number;
  priceIndex: Record<string, number>;
  /** Sample IPv4 addresses per region (from AWS's reachability page), used by the ICMP probe. */
  reachability: Record<string, string[]>;
  regionById: Map<string, Region>;
  countryByCode: Map<string, Country>;
}

/** One residency requirement: users matching `usersIn` may only have data stored where `allowedDataIn` says. */
export interface Residency {
  label: string;
  usersIn: string[];
  allowedDataIn: string[];
}

export interface UserShare {
  code: string;
  share: number; // 0..1, all shares sum to 1
}

export interface Design {
  regions: string[];
  routing: Routing;
}

export interface Spec {
  name: string;
  budgetMonthlyUsd: number;
  latencyTargetMs: number;
  users: UserShare[];
  residency: Residency[];
  candidates?: string[];
  design?: Design;
}
