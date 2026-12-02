import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMyWills, preferredKeyContract, wordToAddress, decodeString, KEY_NAME } from '../lib/discover.js';

const ME = '0x57D1d4DC4e3F05f68ffe78D61193558e0EC71961';
const OTHER = '0x2f0A2e33CaE1B92f37d076a6c051C5C790D35AeB';
const word = (addr) => `0x${'0'.repeat(24)}${addr.slice(2).toLowerCase()}`;
const str = (s) => {
  const hex = Buffer.from(s, 'utf8').toString('hex');
  return `0x${(32).toString(16).padStart(64, '0')}${(hex.length / 2).toString(16).padStart(64, '0')}${hex.padEnd(Math.ceil(hex.length / 64) * 64, '0')}`;
};
const addrOf = (_from, n) => `0x${(0xa000 + n).toString(16).padStart(40, '0')}`;

/// A fake chain: contracts deployed at given nonces, everything else has no code ('0x').
function chain(contracts) {
  const calls = [];
  const call = async (to, data) => {
    calls.push({ to, data });
    const c = contracts[to];
    if (!c) return '0x';
    if (data === '0xf77c4791') {
      if (!c.controller) throw new Error('execution reverted');
      return word(c.controller);
    }
    if (data === '0x06fdde03') {
      if (!c.name) throw new Error('execution reverted');
      return str(c.name);
    }
    if (data === '0x69ecdf92') return c.keyNft ? word(c.keyNft) : '0x';
    throw new Error('unexpected call');
  };
  return { call, calls };
}

test('finds the wills the wallet controls and the key contracts it deployed, newest first', async () => {
  const key1 = addrOf(ME, 10);
  const key2 = addrOf(ME, 43);
  const { call } = chain({
    [addrOf(ME, 8)]: { name: KEY_NAME },
    [key1]: { name: KEY_NAME },
    [addrOf(ME, 12)]: { controller: ME, keyNft: key1 },
    [addrOf(ME, 20)]: { controller: OTHER, keyNft: key1 }, // key handed to someone else: not ours any more
    [addrOf(ME, 30)]: { name: 'Some Token' },
    [key2]: { name: KEY_NAME },
    [addrOf(ME, 45)]: { controller: ME, keyNft: key2 },
  });
  const r = await findMyWills({ account: ME, nonce: 54, call, createAddress: addrOf });
  assert.equal(r.scanned, 54);
  assert.deepEqual(r.wills.map((w) => [w.nonce, w.keyContract]), [[45, key2], [12, key1]]);
  assert.deepEqual(r.keyContracts.map((k) => k.nonce), [43, 10, 8]);
  assert.equal(preferredKeyContract(r), key2);
});

test('scans only the newest maxScan nonces and never more than the batch size at once', async () => {
  const c = chain({ [addrOf(ME, 2)]: { controller: ME } });
  let inFlight = 0;
  let peak = 0;
  const call = async (to, data) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    await new Promise((r) => setTimeout(r, 1));
    try {
      return await c.call(to, data);
    } finally {
      inFlight--;
    }
  };
  const r = await findMyWills({ account: ME, nonce: 1000, call, createAddress: addrOf, maxScan: 30, chunk: 10 });
  assert.equal(r.scanned, 30);
  assert.equal(r.wills.length, 0); // nonce 2 is older than the scanned window
  assert.ok(peak <= 10, `peak ${peak}`);
});

test('a wallet with no transactions makes no calls; RPC errors are treated as "nothing here"', async () => {
  const c = chain({});
  const none = await findMyWills({ account: ME, nonce: 0, call: c.call, createAddress: addrOf });
  assert.deepEqual(none, { wills: [], keyContracts: [], scanned: 0 });
  assert.equal(c.calls.length, 0);
  const flaky = await findMyWills({ account: ME, nonce: 3, call: async () => { throw new Error('429'); }, createAddress: addrOf });
  assert.deepEqual(flaky.wills, []);
});

test('preferredKeyContract falls back to the newest key contract', () => {
  assert.equal(preferredKeyContract({ wills: [], keyContracts: [{ address: '0xbb', nonce: 9 }, { address: '0xaa', nonce: 3 }] }), '0xbb');
  assert.equal(preferredKeyContract({ wills: [], keyContracts: [] }), null);
});

test('decoders reject anything that is not a clean address word or ABI string', () => {
  assert.equal(wordToAddress(word(ME)), ME.toLowerCase());
  assert.equal(wordToAddress('0x'), null);
  assert.equal(wordToAddress(`0x${'f'.repeat(64)}`), null); // dirty high bytes
  assert.equal(decodeString(str(KEY_NAME)), KEY_NAME);
  assert.equal(decodeString('0x'), null);
  assert.equal(decodeString(word(ME)), null);
});
