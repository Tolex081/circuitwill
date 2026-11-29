import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SETUP_CIRCUITS,
  CPU_ARGS,
  gateCount,
  setupNeeds,
  readPublished,
  writePublished,
  readProgress,
  writeProgress,
  publishedKey,
} from '../lib/setup.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SLUG = { dailyCap: 'daily-cap', whitelist: 'payee-whitelist', confirmation: 'confirmation', freeze: 'freeze' };

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
}

test('the embedded netlists are exactly the committed circuit builds', () => {
  for (const c of SETUP_CIRCUITS) {
    const file = readFileSync(join(root, 'circuits', SLUG[c.key], 'build', `${SLUG[c.key]}.netlist.hex`), 'utf8').trim();
    assert.equal(c.netlist, file, c.key);
  }
});

test('gate counts and pinouts match the README (447 + 237 + 160 + 1 = 845) and the escrow kinds', () => {
  assert.deepEqual(SETUP_CIRCUITS.map((c) => [c.key, c.kind, c.nIn, c.gates]), [
    ['dailyCap', 1, 96, 447],
    ['whitelist', 2, 97, 237],
    ['confirmation', 3, 65, 160],
    ['freeze', 4, 1, 1],
  ]);
  assert.equal(SETUP_CIRCUITS.reduce((n, c) => n + c.gates, 0), 845);
  assert.throws(() => gateCount('0x00'), /7-byte/);
});

test('createCPU arguments: the runbook supply cap and a zero NAND price', () => {
  assert.deepEqual(CPU_ARGS, ['CircuitWill', 'CWILL', 'CircuitWill rule circuits', 1000000n, 0n]);
});

const FEES = { deployFee: 10000000n, protocolFee: 1000000n, tapeoutFee: 1300000000000000n };

test('a fresh setup needs 0.11 BEM, 845 NAND and four tapeout fees', () => {
  const n = setupNeeds({ ...FEES });
  assert.equal(n.createCpu, true);
  assert.equal(n.mint, 845n);
  assert.equal(n.bem, 11000000n);
  assert.equal(n.okbFees, 5200000000000000n);
  assert.equal(n.remaining.length, 4);
});

test('a resumed setup only charges what is left', () => {
  // CPU created and NAND minted, Daily limit published: 3 tapeouts, no BEM.
  const n = setupNeeds({ ...FEES, progress: { processor: '0x' + '1'.repeat(40), ids: { dailyCap: '1' } }, nand: 398n });
  assert.equal(n.createCpu, false);
  assert.equal(n.mint, 0n);
  assert.equal(n.bem, 0n);
  assert.equal(n.okbFees, 3900000000000000n);
  assert.deepEqual(n.remaining.map((c) => c.key), ['whitelist', 'confirmation', 'freeze']);
  // CPU created, only part of the NAND: mint the rest, one protocol fee.
  const m = setupNeeds({ ...FEES, progress: { processor: '0x' + '1'.repeat(40), ids: {} }, nand: 100n });
  assert.equal(m.mint, 745n);
  assert.equal(m.bem, 1000000n);
});

test('published sets are stored per network and validated on read', () => {
  const s = memoryStorage();
  const rpc = 'https://rpc.xlayer.tech';
  assert.equal(readPublished(s, rpc), null);
  writePublished(s, rpc, { processor: '0x' + 'a'.repeat(40), circuitIds: { dailyCap: 13n, whitelist: 14n, confirmation: 15n, freeze: 16n } });
  assert.deepEqual(readPublished(s, rpc), { processor: '0x' + 'a'.repeat(40), circuitIds: { dailyCap: '13', whitelist: '14', confirmation: '15', freeze: '16' } });
  assert.equal(readPublished(s, 'http://127.0.0.1:8545'), null, 'another network sees nothing');
  assert.equal(readPublished(s, 'HTTPS://RPC.XLAYER.TECH')?.processor, '0x' + 'a'.repeat(40), 'the key ignores case');
  s.setItem(publishedKey(rpc), JSON.stringify({ processor: '0x' + 'a'.repeat(40), circuitIds: { dailyCap: '1' } }));
  assert.equal(readPublished(s, rpc), null, 'an incomplete set is ignored');
  s.setItem(publishedKey(rpc), 'not json');
  assert.equal(readPublished(s, rpc), null);
  assert.equal(readPublished(null, rpc), null);
});

test('progress is per network and wallet, and survives bigint ids', () => {
  const s = memoryStorage();
  const rpc = 'https://rpc.xlayer.tech';
  assert.deepEqual(readProgress(s, rpc, '0xAbC'), { processor: null, ids: {} });
  writeProgress(s, rpc, '0xAbC', { processor: '0x' + 'b'.repeat(40), ids: { dailyCap: 13n } });
  assert.deepEqual(readProgress(s, rpc, '0xabc'), { processor: '0x' + 'b'.repeat(40), ids: { dailyCap: '13' } });
  assert.deepEqual(readProgress(s, rpc, '0xdef'), { processor: null, ids: {} });
});
