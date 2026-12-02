// Finds the CircuitWills a wallet controls, and the CircuitWillKey contracts it deployed, from the chain alone.
//
// The dashboard deploys both straight from the owner's wallet, so they sit at the wallet's CREATE addresses
// (sender + nonce). Reading `controller()` and `name()` at each of those addresses finds them on any device, without
// an indexer or a registry contract. Only view calls are made. Wills whose key was transferred to this wallet, or
// that another wallet created, are not found this way; the "opened on this device" list still covers them.

const SEL_CONTROLLER = '0xf77c4791'; // controller()
const SEL_NAME = '0x06fdde03'; // name()
const SEL_CONTROLLER_NFT = '0x69ecdf92'; // controllerNft()
export const KEY_NAME = 'CircuitWill Key';

/// The address in a 32-byte ABI word, lower case, or null.
export function wordToAddress(hex) {
  if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(hex)) return null;
  if (!/^0{24}$/.test(hex.slice(2, 26))) return null;
  return `0x${hex.slice(26).toLowerCase()}`;
}

/// An ABI-encoded `string` return value, or null if it is not one.
export function decodeString(hex) {
  if (typeof hex !== 'string' || !/^0x[0-9a-fA-F]*$/.test(hex) || hex.length < 2 + 128) return null;
  const offset = Number.parseInt(hex.slice(2, 66), 16);
  if (offset !== 32) return null;
  const len = Number.parseInt(hex.slice(66, 130), 16);
  if (!Number.isSafeInteger(len) || len > 256 || hex.length < 130 + len * 2) return null;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = Number.parseInt(hex.slice(130 + i * 2, 132 + i * 2), 16);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/// Runs `fn` over `items` `size` at a time (X Layer's public RPC accepts batches of up to 10 calls).
async function inChunks(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/// Looks at the newest `maxScan` CREATE addresses of `account` (nonce - 1 down to nonce - maxScan).
/// `call(to, data)` is an eth_call that resolves to the return data ('0x' for no code) and may throw on a revert.
/// `createAddress(account, n)` is the CREATE address for nonce n (ethers.getCreateAddress).
/// Returns `{ wills: [{ escrow, nonce, keyContract }], keyContracts: [{ address, nonce }], scanned }`, newest first.
/// Wills are only those whose controller() is `account` now.
export async function findMyWills({ account, nonce, call, createAddress, maxScan = 400, chunk = 10 }) {
  const me = String(account).toLowerCase();
  const n = Math.max(0, Number(nonce) || 0);
  const nonces = [];
  for (let i = n - 1; i >= Math.max(0, n - maxScan); i--) nonces.push(i);
  const safe = async (to, data) => {
    try {
      return await call(to, data);
    } catch {
      return null;
    }
  };
  const found = await inChunks(nonces, Math.max(1, Math.floor(chunk / 2)), async (i) => {
    const address = createAddress(account, i);
    const [ctrl, name] = await Promise.all([safe(address, SEL_CONTROLLER), safe(address, SEL_NAME)]);
    return { nonce: i, address, controller: wordToAddress(ctrl), name: decodeString(name) };
  });
  const keyContracts = found.filter((f) => f.name === KEY_NAME).map((f) => ({ address: f.address, nonce: f.nonce }));
  const mine = found.filter((f) => f.controller === me);
  const wills = await inChunks(mine, chunk, async (f) => ({
    escrow: f.address,
    nonce: f.nonce,
    keyContract: wordToAddress(await safe(f.address, SEL_CONTROLLER_NFT)),
  }));
  return { wills, keyContracts, scanned: nonces.length };
}

/// The key contract a new will should reuse: the one the newest found will uses, else the newest one deployed.
export function preferredKeyContract({ wills, keyContracts }) {
  const fromWill = wills.find((w) => w.keyContract)?.keyContract;
  if (fromWill) {
    const match = keyContracts.find((k) => k.address.toLowerCase() === fromWill);
    return match ? match.address : fromWill;
  }
  return keyContracts[0]?.address ?? null;
}
