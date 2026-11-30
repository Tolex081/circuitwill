import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanLogs, firstBlockWith } from '../lib/logscan.js';

/// A fake chain: one log per block in `events`, fingerprint = how many events happened up to block n.
function chain(events, { chunk = 100, failFp = () => false, failLogs = () => false } = {}) {
  const calls = { logs: 0, fp: 0, maxSpan: 0 };
  const getLogs = async (a, b) => {
    calls.logs++;
    calls.maxSpan = Math.max(calls.maxSpan, b - a + 1);
    if (b - a + 1 > chunk) throw new Error('block range too large');
    if (failLogs(a)) throw new Error('flaky');
    return events.filter((n) => n >= a && n <= b).map((n) => ({ blockNumber: n, index: 0, transactionHash: `0x${n}` }));
  };
  const fingerprint = async (n) => {
    calls.fp++;
    if (failFp(n)) throw new Error('no state');
    return events.filter((e) => e <= n).length;
  };
  return { getLogs, fingerprint, calls };
}

test('finds every event and only reads windows where something happened', async () => {
  const events = [1000, 1003, 1050, 400_000, 400_001, 1_200_000];
  const c = chain(events);
  const logs = await scanLogs({ from: 1000, to: 1_250_000, chunk: 100, ...c });
  assert.deepEqual(logs.map((l) => l.blockNumber), events);
  assert.ok(c.calls.maxSpan <= 100);
  assert.ok(c.calls.logs <= 8, `${c.calls.logs} getLogs calls`);
  assert.ok(c.calls.fp <= 80, `${c.calls.fp} fingerprints`);
});

test('a quiet contract costs a couple of calls, however old', async () => {
  const c = chain([5]);
  const logs = await scanLogs({ from: 5, to: 2_000_000, chunk: 100, ...c });
  assert.deepEqual(logs.map((l) => l.blockNumber), [5]);
  assert.equal(c.calls.logs, 1);
  assert.equal(c.calls.fp, 2);
});

test('events on window edges and in the last block are not lost', async () => {
  const events = [0, 99, 100, 101, 199, 200, 12_345, 99_999];
  const c = chain(events);
  const logs = await scanLogs({ from: 0, to: 99_999, chunk: 100, ...c });
  assert.deepEqual(logs.map((l) => l.blockNumber), events);
});

test('a failing fingerprint means "read it", so nothing is missed', async () => {
  const events = [10, 5_000, 9_000];
  const c = chain(events, { failFp: (n) => n > 4_000 && n < 6_000 });
  const logs = await scanLogs({ from: 10, to: 10_000, chunk: 100, retries: 1, ...c });
  assert.deepEqual(logs.map((l) => l.blockNumber), events);
});

test('flaky getLogs calls are retried; a range shorter than one chunk works', async () => {
  let fails = 2;
  const c = chain([3, 7], { failLogs: () => fails-- > 0 });
  const logs = await scanLogs({ from: 1, to: 50, chunk: 100, ...c });
  assert.deepEqual(logs.map((l) => l.blockNumber), [3, 7]);
  assert.deepEqual(await scanLogs({ from: 9, to: 8, chunk: 100, ...c }), []);
});

test('firstBlockWith finds the creation block', async () => {
  assert.equal(await firstBlockWith(async (n) => n >= 77_269_850, 0, 77_276_000), 77_269_850);
  assert.equal(await firstBlockWith(async () => false, 0, 10), null);
  assert.equal(await firstBlockWith(async () => true, 0, 10), 0);
});
