# CircuitWill

**Spending rules for your crypto that no one can talk around: not a hacker, not a scammer, not an AI agent.**

CircuitWill is a smart-contract wallet ("a will") for USDT0 on X Layer. You set a few rules: a daily limit,
trusted recipients, your approval for large payments, an emergency freeze. Every payment is checked by small
NAND-gate circuits taped out on [TapeOut](https://github.com/TapeOutProtocol). If any circuit says no, the money does
not move, and the page explains why in plain words. No button, server or AI agent can override a circuit.

[**Watch the demo**](https://youtu.be/l7zD13iQEA8) ·
[**Open the app**](https://circuitwill.vercel.app/) ·
[**See the live will**](https://circuitwill.vercel.app/frontend/?escrow=0xE53DCc900Cb3b87Ea2052247A5f9d1fFf2aD3968&from=77272011) ·
[Technical reference](docs/TECHNICAL.md)

[![CircuitWill demo video](https://i.ytimg.com/vi/l7zD13iQEA8/hqdefault.jpg)](https://youtu.be/l7zD13iQEA8)

## Key facts

| | |
|---|---|
| Hackathon | TapeOut ecosystem hackathon on X Layer |
| Type | App (website) built on TapeOut circuits, plus the four circuits themselves |
| Network | X Layer mainnet (chain 196), live since 2026-11-30 |
| Demo video | <https://youtu.be/l7zD13iQEA8> |
| App | <https://circuitwill.vercel.app/> (no install, works in any wallet that supports X Layer) |
| TapeOut processor | [`0x099004AAf7142FB7AD849C4714Cf943583Bca773`](https://www.oklink.com/x-layer/evm/address/0x099004AAf7142FB7AD849C4714Cf943583Bca773) |
| Circuit IDs | **1** Daily limit (447 NAND) · **2** Trusted recipients (237) · **3** Approval (160) · **4** Freeze (1) |
| Live CircuitWill | [`0xE53DCc900Cb3b87Ea2052247A5f9d1fFf2aD3968`](https://www.oklink.com/x-layer/evm/address/0xE53DCc900Cb3b87Ea2052247A5f9d1fFf2aD3968) |
| Key NFT contract | [`0xc6A10Aaf1504EBeB386EAD24436Cb66c38297EDB`](https://www.oklink.com/x-layer/evm/address/0xc6A10Aaf1504EBeB386EAD24436Cb66c38297EDB) |
| Verified source | Both contracts are verified on Sourcify with an exact match: [escrow](https://repo.sourcify.dev/196/0xE53DCc900Cb3b87Ea2052247A5f9d1fFf2aD3968), [key](https://repo.sourcify.dev/196/0xc6A10Aaf1504EBeB386EAD24436Cb66c38297EDB) |
| A blocked payment | [`0x2f7248a9…`](https://www.oklink.com/x-layer/evm/tx/0x2f7248a97a1f87de63b038bdf7ae3baffdd44ef6df262965afee77957f40fe40): 1.2 USDT0, stopped by the Daily limit and Approval circuits |
| An allowed payment | [`0x4b6416a7…`](https://www.oklink.com/x-layer/evm/tx/0x4b6416a7200319dfbf40baa3c241799fabdf08d84d05ccda0b356235788f9d2b): 0.4 USDT0, all four circuits said yes |
| Tests | 128 contract tests, 39 circuit tests, 80+ dashboard tests, all passing |

Every deployment transaction and fee is listed in [Mainnet deployment](docs/TECHNICAL.md#mainnet-deployment-2026-11-30).

## The problem

Crypto payments can't be taken back. One wrong click, a convincing scammer or a misbehaving AI agent can empty a
wallet in seconds. Existing limits live in apps and servers that can be bypassed, and "AI guardrails" are usually
prompts that a clever message can talk around.

CircuitWill puts the rules in circuits on chain. A circuit doesn't read messages and can't be persuaded: it gets
a few numbers (amount, spent today, the limit) and returns allow or deny.

## How it's different

| Existing approach | Where it falls short | CircuitWill |
|---|---|---|
| Limits in an exchange or wallet app | Kept on a company server. Whoever gets into the account, or the company itself, can change them. | The rules live on chain. No server is involved, and loosening a rule waits 24 hours in public. |
| AI agent "guardrails" | Usually a prompt or a policy server. A clever message or a bug can get around them. | The agent can only propose payments. Circuits decide, and they don't read messages. |
| On-chain spending-limit modules | Each limit is fixed code. A blocked payment just fails and leaves no record or reason. | Every rule is a swappable circuit, including rules you write as a sentence. Blocked payments are saved too, with the inputs and the reason, and anyone can re-check them gate by gate. |

## How it works

```
 You or your AI agent                CircuitWill escrow                  TapeOut circuits
 ────────────────────       ───────────────────────────────       ─────────────────────────
 "Pay 30 USDT0 to Ana"  ──▶  packs the facts for each rule  ──▶   Daily limit      ALLOW
                             (amount, spent today, ...)           Trusted list     ALLOW
                                                                   Approval         DENY
                        ◀──  all ALLOW? send the money.    ◀──    Freeze           ALLOW
                             any DENY? block it and record why.
```

| Rule | What it does |
|---|---|
| **Daily limit** | At most X USDT0 can leave per day. |
| **Trusted recipients** | New addresses wait a cooling-off period and can only receive a small trial amount. |
| **Approval** | Payments above X need the owner to approve that exact payment first. |
| **Freeze** | One switch that blocks everything. |
| **Custom rules** | Write a rule as a sentence ("no more than 200 USDT0 in any 7 days"). Fixed code compiles it into a NAND circuit that you can see and test before you sign. |

What makes it trustworthy:

- **Circuits decide, not the app.** The escrow calls TapeOut `eval` for every rule on every payment, and only an
  all-ALLOW result moves money. Anything unexpected (a revert, bad output, out of gas) counts as a block.
- **Loosening a rule takes 24 hours.** Making rules stricter applies at once. Unfreezing, raising a limit or trusting
  someone new waits a day in public, so a stolen key can't instantly remove the protection.
- **The AI agent can only propose payments.** It can't change rules, approve or withdraw.
- **The owner is whoever holds the key NFT** (`CircuitWillKey`). Hand it over and control goes with it.
- **Every decision is public and re-checkable.** The inputs each circuit saw are recorded on chain. Anyone can
  re-run them with the **Verify** button or from the command line.

## TapeOut and X Layer features used

| Feature | How CircuitWill uses it |
|---|---|
| TapeOut factory: `createCPU` | Created the CircuitWill processor (CPU) on X Layer, from the website's one-time setup screen |
| NAND transistors (`mint`, paid in BEM) | Minted the 845 gates the four rule circuits need |
| `tapeout` (TAP-02 NAND netlists) | Taped out the four rule circuits (ids 1 to 4). The dashboard can also tape out custom rules |
| `eval` | Called by the escrow for every rule on every payment and withdrawal. This is the only thing that can allow money to move |
| `circuitInfo`, `netlist`, `isCPU` | Checked when a circuit is attached (shape, gate count, netlist hash), and read by the page to verify decisions |
| Offline TAP-02 simulation | The page re-runs each netlist in the browser to verify a recorded decision, preview a payment, and draw every gate lighting up (**Circuit X-ray**) |
| X Layer | USDT0 as the money, OKB for gas, the public RPC for reads, OKLink for links |

## Check it yourself in two minutes (no wallet needed)

1. Open the [live will](https://circuitwill.vercel.app/frontend/?escrow=0xE53DCc900Cb3b87Ea2052247A5f9d1fFf2aD3968&from=77272011).
   The **Overview** shows its balance, today's spending and its rules.
2. Open **History**. You'll see one payment *Sent* and one *Blocked*, each with the reason in plain words.
3. Expand the blocked one and press **Verify this decision**. The page re-runs the TapeOut circuits on the recorded
   inputs and checks the result against the chain.
4. Press **See the circuits work** to watch every NAND gate of the circuit that decided it light up.

To try it with your own wallet, open the [app](https://circuitwill.vercel.app/), connect, and press
**Create a CircuitWill**. It costs only gas, a few cents in OKB.

## Who it's for, and the business

**Users.** People who hold stablecoins and are afraid of losing them:

- people who give an AI agent a wallet and want a hard spending limit it can't get around;
- families: an allowance for a teenager, or protection for an older parent who's a target for scams;
- small teams and DAOs that want a daily limit and an approval step on a shared treasury;
- anyone planning what happens to their crypto if they disappear (check-in custom rules for a beneficiary).

**How we reach them.** The X Layer and OKX Wallet community first, then AI-agent builders, who need guardrails for
the wallets they give their agents. Every blocked payment is a public, verifiable story ("this circuit stopped a 1.2
USDT0 payment"), which makes it easy to share.

**Revenue model (planned).**

1. **Custom rules:** a small fee to publish a custom rule circuit, on top of TapeOut's tapeout fee.
2. **Rule marketplace:** designers publish reusable rule circuits, and earn when other wills attach them.
   CircuitWill takes a share.
3. **For agent platforms:** a paid integration that gives every agent wallet a CircuitWill with sensible default
   limits, priced per active will.

The four core rules stay free, apart from gas.

**Why people keep using it.** The money lives in the will, so every payment goes through it. AI agents use it
continuously. Changing a rule to loosen it takes a day, so users stay with the rules they set instead of switching
tools on impulse. Check-in rules for a beneficiary keep owners coming back.

## What's next

1. **Custom rules on mainnet.** Publish the first sentence-written rules on X Layer. So far they run only on a local copy.
2. **An agent kit.** A small SDK and tool definition, so an AI agent's wallet can be set up as a CircuitWill with
   sensible default limits in one step.
3. **The rule marketplace.** Designers publish reusable rule circuits, and other wills attach them.
4. **Bigger amounts.** 64-bit circuits to lift the 4,294 USDT0 cap per value.
5. **An independent audit** of the escrow and key contracts before larger balances are encouraged.
6. **Beneficiary check-ins on mainnet**, so a will can pass to someone you choose if you stop checking in.

## Built during the event

CircuitWill is a new project, started and built during the event. Everything in this repository is new work:

- the escrow and key contracts, with fail-closed TapeOut evaluation and the 24-hour delay on loosening rules;
- the four rule circuits as NAND netlists, with a reference simulator, edge-case tests and 20,000 random test vectors per circuit;
- custom rules: a sentence-to-circuit compiler, a rule builder in the page, and on-chain pinning of each rule;
- the dashboard: create, fund, pay, approve, freeze, history, Verify, Circuit X-ray and payment preview;
- a one-time setup screen that publishes the circuits on TapeOut from a browser wallet, which is how the mainnet
  deployment was done.

## Run it locally

You need [Node.js 20+](https://nodejs.org), [Foundry](https://getfoundry.sh) and Git.

```powershell
git clone --recursive https://github.com/Tolex081/circuitwill.git
```

```powershell
cd circuitwill
```

**Tests:**

```powershell
cd circuits; npm test; cd ..
```

```powershell
cd contracts; forge test; cd ..
```

```powershell
cd frontend; npm test; cd ..
```

**The dashboard with test money**, on a local copy of X Layer with the real TapeOut contracts. Use three terminals,
each started in the `circuitwill` folder.

Terminal 1, the local chain (leave it running):

```powershell
anvil --fork-url https://rpc.xlayer.tech --fork-block-number 76350000 --retries 20 --fork-retry-backoff 1500 --compute-units-per-second 50
```

Terminal 2, tape out the circuits and fund a test account (once per anvil start):

```powershell
cd frontend; powershell -ExecutionPolicy Bypass -File scripts/setup-anvil.ps1
```

Terminal 3, the website (leave it running):

```powershell
node frontend/serve.mjs
```

Open <http://127.0.0.1:5173/frontend/>, press **Use the test owner account**, then **Create a CircuitWill**.

## Repository map

| Folder | What it is |
|---|---|
| [`contracts/`](contracts) | Solidity (Foundry): `CircuitWillEscrow` (payments, rules, decision log), `CircuitWillKey` (the key NFT), input packers, the fail-closed TapeOut adapter, tests |
| [`circuits/`](circuits) | Generators for the four rule circuits and the custom-rule examples (NAND netlists), the TAP-02 simulator, tests |
| [`frontend/`](frontend) | The dashboard: plain HTML and JavaScript, no build step. `lib/` holds verification, X-ray, preview and the rule compiler |
| [`docs/`](docs) | Technical reference, mainnet runbook, TapeOut notes, original spec and design notes |

## Documentation

- [`docs/TECHNICAL.md`](docs/TECHNICAL.md): every function, circuit pinout, event, deployment record and known limitation
- [`docs/TAPEOUT_INTERFACE.md`](docs/TAPEOUT_INTERFACE.md): what is verified about TapeOut and what is not
- [`docs/MAINNET_RUNBOOK.md`](docs/MAINNET_RUNBOOK.md): deploying your own set from the command line, with costs
- [`docs/RULE_BUILDER_RESEARCH.md`](docs/RULE_BUILDER_RESEARCH.md): how custom rules are designed and kept safe
- [`docs/RULE_SUGGESTIONS.md`](docs/RULE_SUGGESTIONS.md): the 24-hour delay on loosening rules
- [`docs/SPEC.md`](docs/SPEC.md): the original product spec

## Limitations

- Each amount or limit is at most about 4,294 USDT0, because the circuits use 32-bit numbers.
- TapeOut itself is unaudited and upgradeable by its owner. The escrow records each circuit's netlist hash and every
  input and output, but can't prevent an upgrade.
- Custom rules have been published only on a local copy of X Layer so far, not on mainnet.
- The optional Walrus Memory hints use a local stand-in in the browser.

The full list is in [Known limitations](docs/TECHNICAL.md#known-limitations).

## License

[MIT](LICENSE)
