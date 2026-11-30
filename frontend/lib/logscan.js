// Reads a contract's events on RPCs that cap eth_getLogs at a small block range (X Layer's public RPC allows about
// 100 blocks per call, and makes about a block a second). Walking every window since creation would take thousands
// of calls, so the range is split into `fanout` parts instead (probed together, so one HTTP batch per level), and a
// part is skipped when a cheap fingerprint of the contract's state is the same at both ends. The caller picks a
// fingerprint that must change whenever an event it reads is emitted (for the escrow: its decision and custom-rule
// counters and the key holder's nonce). Only the windows where
// something happened are read with eth_getLogs. No DOM, no network of its own; tested in test/logscan.test.mjs.

/// Logs in blocks [from, to], oldest first. `getLogs(a, b)` reads blocks [a, b] (b - a + 1 <= chunk);
/// `fingerprint(n)` describes the state after block n. A fingerprint that fails counts as "changed", so a failing
/// probe costs extra reads, never missed events.
export async function scanLogs({ from, to, chunk, getLogs, fingerprint, fanout = 8, concurrency = 16, retries = 3 }) {
  if (!(chunk >= 1)) throw new Error('chunk must be at least 1');
  if (to < from) return [];
  const limit = gate(concurrency);
  const out = [];
  const read = async (a, b) => {
    for (let s = a; s <= b; s += chunk) {
      const e = Math.min(b, s + chunk - 1);
      out.push(...(await limit(() => retry(() => getLogs(s, e), retries))));
    }
  };
  let unique = 0;
  const fp = (n) => limit(() => retry(() => fingerprint(n), retries)).then(String, () => `\u0000failed:${unique++}`);
  // Blocks (a, b], given the fingerprints at a and b.
  const walk = async (a, b, fa, fb) => {
    if (fa === fb || b <= a) return;
    if (b - a <= chunk) return read(a + 1, b);
    const k = Math.max(2, Math.min(fanout, Math.ceil((b - a) / chunk)));
    const pts = Array.from({ length: k + 1 }, (_, i) => a + Math.floor(((b - a) * i) / k));
    const fps = [fa, ...(await Promise.all(pts.slice(1, -1).map(fp))), fb];
    await Promise.all(pts.slice(0, -1).map((p, i) => walk(p, pts[i + 1], fps[i], fps[i + 1])));
  };
  // The first window is read outright: before `from` there may be no contract to fingerprint.
  const first = Math.min(to, from + chunk - 1);
  const [, fa, fb] = await Promise.all([read(from, first), fp(first), first < to ? fp(to) : null]);
  if (first < to) await walk(first, to, fa, fb);
  const seen = new Set();
  return out
    .filter((l) => {
      const k = `${l.transactionHash}:${l.index ?? l.logIndex}`;
      return seen.has(k) ? false : (seen.add(k), true);
    })
    .sort((x, y) => x.blockNumber - y.blockNumber || (x.index ?? x.logIndex) - (y.index ?? y.logIndex));
}

/// The first block at which `has(n)` is true (and stays true), in [lo, hi]; null if it is false at hi. Each round
/// probes `fanout` blocks together, so about log_fanout(hi - lo) round trips.
export async function firstBlockWith(has, lo, hi, fanout = 16) {
  if (!(await has(hi))) return null;
  while (lo < hi) {
    const span = hi - lo;
    const pts = [...new Set(Array.from({ length: Math.min(fanout, span) }, (_, i) => lo + Math.floor((span * i) / Math.min(fanout, span))))];
    const ok = await Promise.all(pts.map(has));
    const j = ok.indexOf(true);
    if (j === 0) return lo;
    if (j === -1) lo = pts.at(-1) + 1;
    else {
      lo = pts[j - 1] + 1;
      hi = pts[j];
    }
  }
  return lo;
}

function gate(n) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || !queue.length) return;
    active++;
    const { fn, ok, fail } = queue.shift();
    fn().then(ok, fail).finally(() => {
      active--;
      next();
    });
  };
  return (fn) => new Promise((ok, fail) => (queue.push({ fn, ok, fail }), next()));
}

async function retry(fn, times) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i + 1 >= times) throw e;
      await new Promise((r) => setTimeout(r, 300 * 2 ** i));
    }
  }
}
