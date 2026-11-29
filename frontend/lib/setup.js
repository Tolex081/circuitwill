// Pure helpers for the one-time "Publish the rule circuits" step (setup-circuits.js): which circuits, how many NAND
// gates, what it costs, and where the result is remembered. No DOM, no network; tested in test/setup.test.mjs.

import { OFFICIAL_NETLISTS } from './official-netlists.js';

/// The four official rule circuits, in tapeout order. `kind` is the escrow's CircuitKind, `nIn` its pinout.
export const SETUP_CIRCUITS = [
  { key: 'dailyCap', kind: 1, name: 'Daily limit', nIn: 96 },
  { key: 'whitelist', kind: 2, name: 'Trusted recipients', nIn: 97 },
  { key: 'confirmation', kind: 3, name: 'Approval for large payments', nIn: 65 },
  { key: 'freeze', kind: 4, name: 'Emergency freeze', nIn: 1 },
].map((c) => ({ ...c, netlist: OFFICIAL_NETLISTS[c.key], gates: gateCount(OFFICIAL_NETLISTS[c.key]) }));

/// What createCPU is called with: name, symbol, description, NAND supply cap, NAND mint price. The cap is fixed for
/// the CPU's life and counts every NAND ever minted (docs/MAINNET_RUNBOOK.md, step 1); price 0 means anyone may mint.
export const CPU_ARGS = ['CircuitWill', 'CWILL', 'CircuitWill rule circuits', 1000000n, 0n];

/// TAP-02 netlists are 7 bytes per gate.
export function gateCount(hex) {
  const body = String(hex).replace(/^0x/, '');
  if (body.length % 14 !== 0) throw new Error('A netlist must be a whole number of 7-byte gates.');
  return body.length / 14;
}

/// What is still to do and what it costs, from what is already done. All amounts are bigint base units.
/// `progress` = { processor?, ids: { key: id } }, `nand` = NAND (id 0) the wallet holds on that processor.
export function setupNeeds({ progress = {}, nand = 0n, deployFee, protocolFee, tapeoutFee }) {
  const ids = progress.ids ?? {};
  const remaining = SETUP_CIRCUITS.filter((c) => ids[c.key] == null);
  const gates = BigInt(remaining.reduce((n, c) => n + c.gates, 0));
  const mint = gates > nand ? gates - nand : 0n;
  const createCpu = !progress.processor;
  return {
    createCpu,
    remaining,
    mint,
    bem: (createCpu ? deployFee : 0n) + (mint > 0n ? protocolFee : 0n),
    okbFees: tapeoutFee * BigInt(remaining.length),
  };
}

const PUBLISHED_PREFIX = 'circuitwill:published:v1:';
const PROGRESS_PREFIX = 'circuitwill:setup:v1:';

/// Storage key of the finished set for a network (the RPC the page reads from).
export const publishedKey = (rpc) => PUBLISHED_PREFIX + String(rpc ?? '').toLowerCase();
/// Storage key of an unfinished setup, per network and wallet, so a setup interrupted half way can resume.
export const progressKey = (rpc, account) => `${PROGRESS_PREFIX}${String(rpc ?? '').toLowerCase()}:${String(account ?? '').toLowerCase()}`;

/// Reads a stored set; null unless it names a processor address and all four circuit ids.
export function readPublished(storage, rpc) {
  try {
    const v = JSON.parse(storage?.getItem(publishedKey(rpc)) ?? 'null');
    if (!v || !/^0x[0-9a-fA-F]{40}$/.test(v.processor ?? '')) return null;
    if (!SETUP_CIRCUITS.every((c) => /^\d+$/.test(String(v.circuitIds?.[c.key] ?? '')))) return null;
    return { processor: v.processor, circuitIds: Object.fromEntries(SETUP_CIRCUITS.map((c) => [c.key, String(v.circuitIds[c.key])])) };
  } catch {
    return null;
  }
}

export function writePublished(storage, rpc, { processor, circuitIds }) {
  storage?.setItem(publishedKey(rpc), JSON.stringify({ processor, circuitIds: Object.fromEntries(Object.entries(circuitIds).map(([k, v]) => [k, String(v)])) }));
}

export function readProgress(storage, rpc, account) {
  try {
    const v = JSON.parse(storage?.getItem(progressKey(rpc, account)) ?? 'null');
    return v && typeof v === 'object' ? { processor: v.processor ?? null, ids: v.ids ?? {} } : { processor: null, ids: {} };
  } catch {
    return { processor: null, ids: {} };
  }
}

export function writeProgress(storage, rpc, account, progress) {
  storage?.setItem(progressKey(rpc, account), JSON.stringify({ processor: progress.processor ?? null, ids: Object.fromEntries(Object.entries(progress.ids ?? {}).map(([k, v]) => [k, String(v)])) }));
}
