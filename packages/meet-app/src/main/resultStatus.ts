// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Vincent Rouleau <https://github.com/vrouleau/sauvetagesportif>
//
// This file is part of Sauvetage Sportif (AGPL-3.0-or-later; see LICENSE).

/**
 * swimresult/relay `resultstatus` — Splash's own encoding (Splash reads our rows directly).
 * Verified against real Splash meet files (.mdb): a DSQ is 2 (time and dsqitemid kept),
 * 3 = "forf.nd." (DNS, no time), 4 = exhibition. DNF and WDR (forf.décl.) have not been confirmed against Splash;
 * 5 is a best guess (seen once, on a relay) — check it in Splash before relying on it.
 */
export const RS_DSQ = 2
export const RS_DNS = 3
export const RS_DNF = 5
export const RS_EXH = 4
/** Withdrawal declared in advance ("forf.décl."). UNVERIFIED guess — 6 is the common no-time status in official heats of real meets. */
export const RS_WDR = 6

export type ResultStatusName = 'DNS' | 'DNF' | 'WDR' | 'DSQ' | 'EXH'

export function decodeResultStatus(s: number | null | undefined): ResultStatusName | null {
  if (s === RS_DNS) return 'DNS'
  if (s === RS_DNF) return 'DNF'
  if (s === RS_WDR) return 'WDR'
  if (s === RS_DSQ) return 'DSQ'
  if (s === RS_EXH) return 'EXH'
  return null
}

export function encodeResultStatus(s: string | null | undefined): number | null {
  switch ((s ?? '').toUpperCase()) {
    case 'DNS': return RS_DNS
    case 'DNF': return RS_DNF
    case 'WDR': return RS_WDR
    case 'DSQ': return RS_DSQ
    case 'EXH': return RS_EXH
    default: return null
  }
}
