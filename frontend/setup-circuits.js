// One-time "Publish the rule circuits" screen. On a network where no official CircuitWill circuits exist yet, the
// owner creates a TapeOut CPU (BEM fee), mints the 845 NAND gates (BEM fee) and tapes out the four rule circuits
// (OKB fee each), all from the browser wallet, in the same order as script/TapeOutCircuit.s.sol and Deploy.s.sol. Each finished
// step is saved, so an interrupted setup resumes where it stopped. The result (processor + four circuit ids) is
// remembered for this network and used by the Create wizard. DOM code; the arithmetic is in lib/setup.js.

import { SETUP_CIRCUITS, CPU_ARGS, setupNeeds, readProgress, writeProgress, writePublished } from './lib/setup.js';

const FACTORY_ABI = [
  'function createCPU(string name, string symbol, string description, uint256 supplyCap, uint256 mintPrice)',
  'function cpuCount() view returns (uint256)',
  'function cpus(uint256) view returns (address)',
  'function isCPU(address) view returns (bool)',
  'function deployFee() view returns (uint256)',
  'function protocolFee() view returns (uint256)',
  'function bem() view returns (address)',
];
const CIRCUITS_ABI = [
  'function tapeout(bytes netlist, uint32 nIn, uint32 nOut) payable returns (uint256)',
  'function TAPEOUT_FEE() view returns (uint256)',
  'function transistors() view returns (address)',
  'function netlist(uint256 id) view returns (bytes)',
  'function circuitInfo(uint256 id) view returns (uint32 nIn, uint32 nOut, uint32 nState, uint32 gateCount)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
  'event TapedOut(uint256 indexed circuitId, address indexed author, uint32 gateCount, uint32 nState)',
];
const TRANSISTORS_ABI = ['function balanceOf(address account, uint256 id) view returns (uint256)', 'function mint(uint256 id, uint256 amount)'];
const ERC20_ABI = ['function allowance(address owner, address spender) view returns (uint256)', 'function approve(address spender, uint256 amount) returns (bool)', 'function balanceOf(address) view returns (uint256)'];

/// `d` = { $, esc, show, ethers, state, sendTx, ask, guard, toast, errorText, short, showScreen, factoryAddr, storage,
/// ensureRead, requireSigner, onDone }.
export function mountSetup(d) {
  const { $, esc, show, ethers } = d;
  const fmtBem = (v) => `${d.ethers.formatUnits(v, 8)} BEM`;
  const fmtOkb = (v) => `${d.ethers.formatEther(v)} OKB`;

  async function readChain() {
    const { state } = d;
    const read = await d.ensureRead();
    const factory = new ethers.Contract(d.factoryAddr(), FACTORY_ABI, read);
    const [deployFee, protocolFee, bemAddr, count] = await Promise.all([factory.deployFee(), factory.protocolFee(), factory.bem(), factory.cpuCount()]);
    const progress = readProgress(d.storage(), state.rpc, state.account);
    // TAPEOUT_FEE lives on each circuits contract; before our CPU exists, read it from the newest one.
    const feeFrom = progress.processor ?? (count > 0n ? await factory.cpus(count - 1n) : null);
    const tapeoutFee = feeFrom ? await new ethers.Contract(feeFrom, CIRCUITS_ABI, read).TAPEOUT_FEE() : 0n;
    let nand = 0n;
    if (progress.processor) {
      const t = await new ethers.Contract(progress.processor, CIRCUITS_ABI, read).transistors();
      nand = await new ethers.Contract(t, TRANSISTORS_ABI, read).balanceOf(state.account, 0);
    }
    const bem = new ethers.Contract(bemAddr, ERC20_ABI, read);
    const [bemBal, okbBal] = await Promise.all([bem.balanceOf(state.account), read.getBalance(state.account)]);
    const needs = setupNeeds({ progress, nand, deployFee, protocolFee, tapeoutFee });
    return { factory, bem, deployFee, protocolFee, tapeoutFee, progress, nand, bemBal, okbBal, needs };
  }

  function renderSummary(c) {
    const { needs } = c;
    const rows = [];
    if (needs.createCpu) rows.push(`Create your TapeOut processor (CPU): <strong>${esc(fmtBem(c.deployFee))}</strong>`);
    else rows.push(`Your processor: <span class="mono">${esc(c.progress.processor)}</span> (already created)`);
    if (needs.mint > 0n) rows.push(`Get ${needs.mint} NAND gates: <strong>${esc(fmtBem(c.protocolFee))}</strong> (one fee for all of them)`);
    for (const circ of SETUP_CIRCUITS) {
      const id = c.progress.ids?.[circ.key];
      rows.push(id != null ? `${esc(circ.name)}: published as circuit #${esc(String(id))}` : `Publish ${esc(circ.name)} (${circ.gates} NAND): <strong>${esc(fmtOkb(c.tapeoutFee))}</strong>`);
    }
    rows.push(`You have ${esc(fmtBem(c.bemBal))} and ${esc(fmtOkb(c.okbBal))}. Network fees (gas) come on top, well under 0.001 OKB in total.`);
    $('setup-costs').innerHTML = rows.map((r) => `<li>${r}</li>`).join('');
    const shortBem = c.bemBal < needs.bem;
    const shortOkb = c.okbBal < needs.okbFees;
    const msg = shortBem
      ? `This needs ${fmtBem(needs.bem)} and the connected wallet has ${fmtBem(c.bemBal)}. BEM on X Layer is token ${c.bem.target}.`
      : shortOkb
        ? `This needs ${fmtOkb(needs.okbFees)} plus gas and the connected wallet has ${fmtOkb(c.okbBal)}.`
        : '';
    $('setup-error').textContent = msg;
    show('setup-error', !!msg);
    $('setup-go').disabled = !!msg;
    $('setup-go').textContent = needs.createCpu ? 'Publish the circuits' : 'Continue publishing';
  }

  async function open() {
    d.requireSigner();
    d.showScreen('setup');
    show('setup-result', false);
    show('setup-go', true);
    show('setup-create', false);
    $('setup-steps').innerHTML = '';
    $('setup-costs').innerHTML = '<li>Reading TapeOut\'s current fees…</li>';
    renderSummary(await readChain());
  }

  /// The CPU created by `rc`: the receipt's log emitter that the factory registers as a CPU, else the slot it took.
  async function cpuFromReceipt(rc, factory, before) {
    for (const addr of [...new Set(rc.logs.map((l) => l.address))]) {
      if (await factory.isCPU(addr).catch(() => false)) return addr;
    }
    return factory.cpus(before);
  }

  function tapeoutId(rc, circuits, me) {
    for (const log of rc.logs) {
      if (log.address.toLowerCase() !== circuits.target.toLowerCase()) continue;
      try {
        const p = circuits.interface.parseLog(log);
        if (p?.name === 'TapedOut') return p.args.circuitId;
        if (p?.name === 'Transfer' && p.args.from === ethers.ZeroAddress && p.args.to.toLowerCase() === me.toLowerCase()) return p.args.tokenId;
      } catch {
        /* another event */
      }
    }
    return null;
  }

  async function publish() {
    const { state } = d;
    const me = state.account;
    const c = await readChain();
    renderSummary(c);
    if (!$('setup-error').classList.contains('hidden')) return;
    const { needs, factory, bem } = c;
    const ok = await d.ask({
      title: 'Publish the rule circuits?',
      body: `Your wallet will ask you to approve up to ${(needs.createCpu ? 2 : 0) + (needs.mint > 0n ? 2 : 0) + needs.remaining.length} transactions, one at a time. In fees this spends ${fmtBem(needs.bem)} and ${fmtOkb(needs.okbFees)}, plus a little gas. Published circuits are permanent and public. You only do this once.`,
      ok: 'Publish',
    });
    if (!ok) return;

    const progress = { ...c.progress, ids: { ...c.progress.ids } };
    const save = () => writeProgress(d.storage(), state.rpc, me, progress);
    const steps = $('setup-steps');
    steps.innerHTML = '';
    const run = async (label, fn) => {
      const li = document.createElement('li');
      li.textContent = label;
      li.className = 'active';
      steps.append(li);
      try {
        const out = await fn();
        li.className = 'done';
        return out;
      } catch (e) {
        li.className = 'fail';
        li.textContent = `${label}: ${d.errorText(e)}`;
        throw e;
      }
    };
    const allowExactly = async (spender, amount, label) => {
      if ((await bem.allowance(me, spender)) >= amount) return;
      await run(label, () => d.sendTx(label, bem, 'approve', [spender, amount]));
    };

    // 1. The CPU (your own TapeOut processor). Pulls deployFee in BEM.
    if (!progress.processor) {
      await allowExactly(factory.target, c.deployFee, `Allow TapeOut's processor fee (${fmtBem(c.deployFee)})`);
      const before = await factory.cpuCount();
      const rc = await run('Create your TapeOut processor', () => d.sendTx('Create TapeOut processor', factory, 'createCPU', CPU_ARGS));
      progress.processor = await cpuFromReceipt(rc, factory, before);
      if (!(await factory.isCPU(progress.processor))) throw new Error(`The new processor ${progress.processor} is not registered with TapeOut.`);
      save();
    }
    const circuits = new ethers.Contract(progress.processor, CIRCUITS_ABI, state.read);

    // 2. NAND gates, one per gate of the circuits still to publish. One mint call, one BEM fee.
    const transistors = new ethers.Contract(await circuits.transistors(), TRANSISTORS_ABI, state.read);
    const remaining = SETUP_CIRCUITS.filter((x) => progress.ids[x.key] == null);
    const gates = BigInt(remaining.reduce((n, x) => n + x.gates, 0));
    const have = await transistors.balanceOf(me, 0);
    if (gates > have) {
      const fee = await factory.protocolFee();
      if (fee > 0n) await allowExactly(transistors.target, fee, `Allow TapeOut's NAND fee (${fmtBem(fee)})`);
      await run(`Get ${gates - have} NAND gates`, () => d.sendTx(`Mint ${gates - have} NAND`, transistors, 'mint', [0, gates - have]));
    }

    // 3. Tape out each circuit, then check what is on chain is exactly this netlist.
    const fee = await circuits.TAPEOUT_FEE();
    for (const x of remaining) {
      const rc = await run(`Publish ${x.name} (${fmtOkb(fee)})`, () => d.sendTx(`Publish ${x.name}`, circuits, 'tapeout', [x.netlist, x.nIn, 1], { value: fee }));
      const id = tapeoutId(rc, circuits, me);
      if (id == null) throw new Error(`${x.name} was published, but its circuit id could not be read from the transaction.`);
      const [info, onChain] = await Promise.all([circuits.circuitInfo(id), circuits.netlist(id)]);
      if (Number(info.nIn) !== x.nIn || Number(info.nOut) !== 1 || Number(info.nState) !== 0 || Number(info.gateCount) !== x.gates)
        throw new Error(`Circuit #${id} does not have the ${x.name} shape.`);
      if (ethers.keccak256(onChain) !== ethers.keccak256(x.netlist)) throw new Error(`Circuit #${id} is not the ${x.name} circuit (its fingerprint differs).`);
      progress.ids[x.key] = id.toString();
      save();
    }

    const result = { processor: progress.processor, circuitIds: progress.ids };
    writePublished(d.storage(), state.rpc, result);
    showResult(result);
    d.toast('The rule circuits are published. You can create your CircuitWill now.', { ok: true });
    d.onDone?.(result);
  }

  function showResult(r) {
    $('setup-result-list').innerHTML = [
      `<li>Processor: <span class="mono">${esc(r.processor)}</span></li>`,
      ...SETUP_CIRCUITS.map((x) => `<li>${esc(x.name)}: circuit <strong>#${esc(String(r.circuitIds[x.key]))}</strong></li>`),
    ].join('');
    show('setup-result', true);
    show('setup-go', false);
    show('setup-create', true);
    $('setup-create').focus();
  }

  $('setup-go').addEventListener('click', (ev) => d.guard(ev.currentTarget, publish));
  $('setup-back').addEventListener('click', () => d.showScreen('start'));
  return { open };
}
