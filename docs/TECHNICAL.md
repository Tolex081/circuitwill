# CircuitWill: technical reference

The full detail behind the [README](../README.md): every contract function, circuit pinout, event format, test
record and known limitation. Paths in this file are relative to the repository root.

A personal money will made of TapeOut circuits on X Layer. Your rules decide whether money can move. An agent can
propose payments, but only the circuits can allow them.

**Status: live on X Layer mainnet since 2026-11-30.** The four rule circuits are taped out on TapeOut processor
`0x099004AAf7142FB7AD849C4714Cf943583Bca773` (ids 1 to 4), a CircuitWill escrow has recorded blocked and allowed
payments through them, and the dashboard at <https://circuitwill.vercel.app/> uses that set for every new will. The
addresses and every transaction are in [Mainnet deployment](#mainnet-deployment-2026-11-30). The repository holds the
escrow and key contracts, the four rule circuits, the custom-rule compiler, tests (local, plus an optional run
against a fork of X Layer mainnet) and the static dashboard (`frontend/`, see [Frontend](#frontend-dashboard)). The
optional [Walrus Memory](#walrus-memory-optional-off-by-default) suggestions are off by default, outside the payment
path, and in the browser run on a clearly labelled local stub: **nothing is connected to Walrus.**

What is verified about TapeOut itself, and what is not: [TapeOut: what is verified](#tapeout-what-is-verified-and-what-is-not).
Comments in `contracts/src` that cite older design notes (`SPEC.md`, `TAPEOUT_INTERFACE.md`, `RULE_BUILDER_RESEARCH.md`)
refer to documents since merged into this file; those source files are left unchanged so they still match the
Sourcify-verified bytecode.

## Layout

```
circuits/                         Node (no dependencies): netlist generators + reference simulator
  lib/tap02.mjs                   TAP-02 NAND encoding and LSB-first evaluator
  lib/gates.mjs                   shared comparator, LSB-first field packing, artifact writer
  daily-cap/build.mjs             Daily Cap (447 NAND)
  payee-whitelist/build.mjs       Payee Whitelist + Cooling-off (237 NAND)
  confirmation/build.mjs          Confirmation Threshold (160 NAND)
  freeze/build.mjs                Freeze (1 NAND)
  <name>/build/                   generated netlist (.hex) and metadata (.json), committed
  test/*.test.mjs                 edge values, bit sweeps, exhaustive small widths, 20k random vectors per circuit
contracts/                        Foundry
  src/CircuitWillEscrow.sol       escrow: circuit-gated payments and withdrawals, rule parameters, decision log
  src/CircuitWillKey.sol          non-burnable ERC-721 controller NFT, with on-chain SVG metadata
  src/interfaces/ITapeOut.sol     TapeOut functions used (eval, circuitInfo, netlist, isCPU)
  src/libraries/TapeOutEval.sol   fail-closed eval adapter (the only code that calls TapeOut eval)
  src/libraries/*Packing.sol      one input packer per circuit, with range checks (reject, never truncate)
  test/                           unit, per-circuit and multi-circuit tests; mocks (NAND-interpreting TapeOut double,
                                  hostile processors)
  test/fork/TapeOutFork.t.sol     optional: real TapeOut + real USDT0 on a local X Layer fork
  script/                         TapeOutCircuit.s.sol, Deploy.s.sol (command-line route, rehearsed on local forks only),
                                  rehearse-anvil.ps1 (local anvil rehearsal of both)
frontend/                         static dashboard, no build step (see "Frontend dashboard")
  index.html, app.js, style.css   the page: welcome, create wizard, overview, send, rules, history, advanced
  app.js, rule-builder.js         page logic; the custom rule builder
  setup-circuits.js               one-time "Publish the rule circuits" screen (how the mainnet set was made)
  lib/reeval.js                   read-only re-evaluation of a decision (shared by the page and the CLI)
  lib/units.js, lib/meta.js       USDT0 parsing with uint32/uint16 limits, input decoding, enum labels
  lib/xray.js                     Circuit X-ray: runs a netlist in the browser and draws every NAND gate
  lib/preview.js                  payment preview: escrow input packing and time rules, simulation, wording
  lib/rule-*.js                   custom rules: templates (ready-made cards), drafting, compiler, English read-back,
                                  suggestions from history
  lib/discover.js, lib/logscan.js finding your wills on any device; reading history within the public RPC's limits
  lib/changes.js, lib/setup.js    waiting (loosening) changes; publishing the circuits
  lib/memory*.js                  optional Walrus Memory hints (off by default)
  artifacts.js                    ABI + bytecode of CircuitWillEscrow / CircuitWillKey, generated from contracts/out
  vendor/                         ethers 6.13.4, motion and the fonts, vendored so the page has no CDN dependency
  serve.mjs                       local static server (127.0.0.1:5173)
  scripts/                        setup-anvil.ps1, build-artifacts.mjs, reevaluate.mjs (CLI), memory-suggest.mjs (agent side)
  test/                           node:test unit tests for the lib/ modules
```

## Setup

Requirements: Node ≥ 20, [Foundry](https://getfoundry.sh) (tested with forge 1.9.0). Dependencies (forge-std
v1.9.4, OpenZeppelin Contracts v5.1.0) are git submodules in `contracts/lib`: clone with `--recursive`, or run
`git submodule update --init` once.

```powershell
cd circuits; npm run build; npm test
```

```powershell
cd contracts; forge build; forge test; forge fmt --check
```

Optional fork run. It reads mainnet state, simulates locally, and broadcasts nothing:

```powershell
cd contracts; $env:XLAYER_FORK_RPC = "https://rpc.xlayer.tech"; forge test --match-path test/fork/TapeOutFork.t.sol -vv
```

Set `XLAYER_FORK_BLOCK` to pin a block. Without `XLAYER_FORK_RPC`, the fork tests are skipped.

The contract tests read `circuits/<name>/build/<name>.netlist.hex`, so the generators, the Solidity tests, the fork
test and the tapeout scripts all use the same artifacts. A circuit test fails if a committed artifact drifts from its
generator. The packing libraries are checked against shared byte vectors that the Node tests also assert, and fuzzed
against an independent bit-by-bit packer in `test/Base.t.sol`.

## How it works

```
proposePayment(to, amount, memo)  (controller NFT owner or active agent)
withdraw(to, amount)              (controller NFT owner only)
        │
        ▼
_execute: assign decisionId → reset spentToday if the UTC day changed
        → for every attached circuit: pack inputs from on-chain state → TapeOut eval (fail-closed)
        → all ALLOW and balance OK → transfer → spentToday += amount → consume the confirmation, if one was used
        → record decisionRecordHash, emit CircuitEvaluated×n, Decision, PaymentAllowed | PaymentBlocked
          (+ ConfirmationConsumed)
        → return (decisionId, allowed)   — the only revert after evaluation starts is InsufficientGas
```

- **Control follows the NFT.** The escrow stores `controllerNft` and `controllerTokenId` and never holds the NFT.
  Management and `withdraw` require `controllerNft.ownerOf(controllerTokenId) == msg.sender`. When the NFT moves to a
  new wallet, the new holder takes control and the old one loses it.
- **The key shows up in wallets.** `CircuitWillKey.tokenURI` returns fully on-chain metadata (a base64 JSON data
  URI with an SVG image, no IPFS or server). The card shows the gate mark, "CircuitWill Key #<id>", the four rule
  colours and the warning "Whoever holds this key controls a CircuitWill. Transfer it only to hand over control."
  The description says the same in full. The key is minted before its escrow exists, so the image does not show the
  will's address. The art cannot be changed after deployment.
- **Agent key.** `setAgent` records who appointed the agent (`agentSetBy`). The agent is active only while that
  address still owns the NFT, so an NFT transfer disables the previous owner's agent. The agent can only call
  `proposePayment`.
- **No bypass.** `withdraw` uses the same evaluation path as a payment: every attached circuit (whitelist,
  confirmation and freeze included) applies, it counts toward `spentToday`, and it is blocked like any payment. If no
  circuits are attached, everything is blocked (`NO_CIRCUITS`).
- **Fail closed.** Each of these becomes a recorded blocked decision: an eval revert, a circuit that uses up its
  whole per-eval gas budget (`evalGasLimit`, default 3M), missing code, malformed or oversized return data,
  out-of-range inputs, insufficient balance, or a failed token transfer. All attached circuits are evaluated and logged
  even after one denies.
- **Gas budget.** Each eval is forwarded `min(evalGasLimit, gasleft() - GAS_RESERVE)`; `GAS_RESERVE` = 250k is held
  back so recording still fits. If an eval fails after using (nearly) all of the gas it was given, and that was less
  than its budget because the caller sent too little gas, the whole call reverts with `InsufficientGas(index)` and
  nothing is recorded. "Nearly" means at least 15/16 of it: TapeOut circuits contracts are beacon proxies, and each
  proxy hop keeps back 1/64 of the gas when the call below it runs out (EIP-150). An underfunded call therefore
  never turns into a blocked decision, and `eth_estimateGas` (which looks for the lowest limit that does not revert)
  returns a limit at which every circuit gets the gas it needs.
- **Daily spend.** `day = uint32(block.timestamp / 86400)`. When `day != lastResetDay`, `spentToday` is reset to 0
  before inputs are packed. It increases only after a successful transfer.
- **Range.** Amounts, the cap, the trial limit and the threshold are `uint32` in token base units (with 6-decimal
  USDT0, at most 4,294.967295 USDT0). Hours are `uint16`. Setters above the width revert (`ValueOutOfRange`). A
  proposal amount above `2^32-1` makes every amount-reading circuit `NOT_EVALUATED` and the decision blocked
  (`INPUT_OUT_OF_RANGE`). Values are never truncated.
- **Reverts** (nothing is recorded): caller not authorized, `to == 0`, `amount == 0`, memo longer than 256 bytes,
  and `InsufficientGas` (see "Gas budget").

### Management functions (controller only)

| Function | Effect |
|---|---|
| `attachCircuit(kind, processor, circuitId)` | At most one circuit per official kind. Checks `isCPU`, and that `circuitInfo` matches the kind's pinout (nIn 96 / 97 / 65 / 1, nOut 1, nState 0), and records `keccak256(netlist)`. Each attached circuit gets a `uid` that never changes |
| `attachCustomRule(processor, circuitId, expectedNetlistHash, specHash, appliesTo, text)` | Up to `MAX_CUSTOM_RULES` (3) custom rules, see [Custom rules](#custom-rules-and-the-loosening-delay). `appliesTo` says which roles the rule limits (owner 1, agent 2, beneficiary 4; 1 to 7). Never delayed: a rule can only block more |
| `queueChange(kind, target, value)` / `applyChange(id)` / `cancelChange(id)` | The delayed path for any change that loosens (see below). `applyChange` works from `eta` until `eta + 7 days`. Removing a circuit is `queueChange(DETACH_CIRCUIT, 0, uid)` |
| `setBeneficiary(address)` / `checkIn()` | Beneficiary (setting one is delayed; removing is not) and the owner's "I'm still here" time, read by custom rules |
| `setRuleDelay(uint256)` | Wait before a loosening change can be applied, 1 hour to 30 days (default 24 hours). Making it longer applies at once |
| `checkCircuit(uid)` | Anyone can re-hash a circuit's netlist; a mismatch marks it tampered, which blocks every payment |
| `setDailyCap(uint256)` | Daily Cap parameter, ≤ `2^32-1` |
| `setPayee(address, bool saved)` / `removePayee(address)` | Payee list. The first `setPayee` records `firstSeen = block.timestamp`; later calls only change `saved`. Removing and re-adding restarts the cooling-off |
| `setTrialLimit(uint256)` | Largest payment to a payee that is not saved, ≤ `2^32-1` |
| `setCoolingOffHours(uint256)` | Hours a payee that is not saved must be known before it can be paid, ≤ 65535 |
| `setConfirmationThreshold(uint256)` | Payments above it need a confirmation, ≤ `2^32-1` |
| `confirmPayment(bytes32 paymentHash)` / `revokeConfirmation(bytes32)` | Confirm (or withdraw the confirmation of) one exact payment, see below |
| `setFrozen(bool)` | Freeze flag. Freezing requires an attached Freeze circuit (`FreezeCircuitNotAttached`), because the flag has no effect without one; unfreezing is always possible |
| `setAgent(address)` | Agent key (or `address(0)` to clear). Naming one is delayed (`queueChange(AGENT, agent, 0)`) while some custom rule limits the owner but not the agent, because the new agent would escape that rule |
| `setEvalGasLimit(uint256)` | Gas budget per eval, 100,000 to 30,000,000 (default 3,000,000). A circuit that uses it all is recorded as REVERTED |

Defaults after deployment are all zero: trial limit 0 (with the whitelist attached, only saved payees can be paid),
threshold 0 (with the confirmation circuit attached, every payment needs a confirmation), not frozen.

**Parameter-change timing.** Every parameter and the circuit list are read when `proposePayment` / `withdraw`
executes; there is no snapshot at proposal time. A change that can only let **less** money move (a lower cap,
freezing, attaching a circuit, a longer delay) applies to the very next decision. A change that can let **more**
money move (a higher cap or limit, a shorter cooling-off, saving a payee, unfreezing, detaching a circuit, setting a
beneficiary, a shorter delay) reverts with `LooseningIsDelayed`; queue it with `queueChange`, wait `ruleDelay`
(24 hours by default), then `applyChange` within 7 days. While no circuit is attached every transfer is blocked
anyway, so every setter applies at once ("setup"). Every change emits an event (`DailyCapSet`, `PayeeSet`,
`PayeeRemoved`, `TrialLimitSet`, `CoolingOffHoursSet`, `ConfirmationThresholdSet`, `PaymentConfirmed`,
`ConfirmationRevoked`, `FrozenSet`, `AgentSet`, `BeneficiarySet`, `CheckedIn`, `RuleDelaySet`, `EvalGasLimitSet`,
`CircuitAttached`, `CustomRuleAttached`, `CircuitDetached`, `CircuitTampered`, `ChangeQueued`, `ChangeApplied`,
`ChangeCancelled`). A decision's `CircuitEvaluated` inputs show exactly which values were in force for it.

### Payment confirmations

```
paymentHash = keccak256(abi.encode(
    keccak256("CircuitWill.Payment(uint256 chainId,address escrow,address to,uint256 amount,uint256 nonce)"),
    block.chainid, escrow, to, amount, paymentNonce[to]))
```

- Get it with `currentPaymentHash(to, amount)` (or `hashPayment(to, amount, nonce)`), then call
  `confirmPayment(paymentHash)` as the current NFT owner.
- At execution, the escrow recomputes the hash from the proposal's `to`, `amount` and the recipient's current nonce.
  The circuit gets `confirmed = 1` only if that exact hash was confirmed, has not expired, and was confirmed by the
  wallet that owns the NFT now (a previous owner's confirmations stop counting after a transfer).
- **Expiry:** usable while `block.timestamp <= confirmedAt + CONFIRMATION_TTL` (1 hour). Confirming again refreshes it.
- **One-time:** when a transfer that was packed with `confirmed = 1` succeeds, the confirmation is deleted, the
  recipient's `paymentNonce` increases (so the same hash can never match again), and `ConfirmationConsumed` is
  emitted. A blocked attempt (another circuit denied, balance, transfer failure) does not consume it; the exact same
  payment can be retried until expiry and still executes at most once.
- A different recipient, amount, nonce, chain or escrow gives a different hash, so a confirmation cannot be used for
  any other payment. It applies to `withdraw` too (same recipient and amount).
- The confirmation is consumed whenever it is used, even if the amount was at or below the threshold.

### Daily Cap circuit

nIn = 96, nOut = 1, 447 NAND. Output bit 0 is `1` if `spent_today + amount <= daily_cap`.

| Bytes | Pins | Value (little-endian) |
|---|---|---|
| 0–3 | 0–31 | amount (uint32) |
| 4–7 | 32–63 | spent_today (uint32) |
| 8–11 | 64–95 | daily_cap (uint32) |

The netlist is a ripple-carry adder, an LSB→MSB comparator, and `AND NOT carry32`: the 33-bit sum is checked, so it
never wraps. The pinout document targets fewer than 150 gates, which is not achievable for a 32-bit add-and-compare
built from 2-input NANDs.

### Payee Whitelist + Cooling-off circuit

nIn = 97, nOut = 1, 237 NAND. Output bit 0 is `is_saved OR (amount <= trial_limit AND age_hours >= cooling_off_hours)`.

| Pins | Value |
|---|---|
| 0 | is_saved |
| 1–16 | age_hours (uint16) |
| 17–48 | amount (uint32) |
| 49–80 | trial_limit (uint32) |
| 81–96 | cooling_off_hours (uint16) |

The 13 input bytes are the little-endian encoding of the 97-bit word
`is_saved | age_hours<<1 | amount<<17 | trial_limit<<49 | cooling_off_hours<<81` (fields are not byte-aligned).
The escrow computes `age_hours = (block.timestamp - firstSeen) / 3600` for a payee added with `setPayee`, and 0 for an
unknown payee (treated as first seen now). Age saturates at 65535 hours (about 7.5 years); because
`cooling_off_hours <= 65535`, the comparison gives the same result as the true age. The netlist is two unsigned
comparators (2 + 5 per further bit) and 3 combining gates. The pinout document targets fewer than 200 gates; this
construction needs 237.

### Confirmation Threshold circuit

nIn = 65, nOut = 1, 160 NAND. Output bit 0 is `amount <= threshold OR confirmed`.

| Bytes | Pins | Value |
|---|---|---|
| 0–3 | 0–31 | amount (uint32, little-endian) |
| 4–7 | 32–63 | threshold (uint32, little-endian) |
| 8 | 64 | confirmed (`0x00` or `0x01`) |

One 32-bit comparator plus 3 gates. The pinout document targets fewer than 100 gates; this construction needs 160.

### Freeze circuit

nIn = 1, nOut = 1, 1 NAND: `allow = NAND(freeze_flag, freeze_flag)`. Input is one byte, `0x00` (allow) or `0x01`
(block). It is combinational: the escrow stores the flag, so no LATCH or `step` is used.

### Custom rules and the loosening delay

A custom rule is a NAND circuit the owner builds from a sentence, on top of the four official rules.

- **Pinout ("facts v1", `CustomFactsPacking.sol`).** nIn 256, nOut 1. Money in cents, LSB first: `amount_c` (0-31),
  spent today / last 7 days / this month **after** this payment (32-127), balance after (128-159), payments today
  after (160-167), 15-minute slot of the UTC week (168-177), payee trusted (178) / known (179) / paid before (180), payee age
  in hours (181-196), hours since the owner's last check-in (197-212), caller role (213-214: owner, AI helper,
  beneficiary), confirmed (215), is withdrawal (216). The escrow fills these itself; `customFactsFor` shows them.
- **Composition.** Payments need every attached circuit to allow (AND), so a custom rule can only block more.
  Attaching one is never delayed; removing one is a loosening change. Up to 3 custom rules, each at most 1,000 gates.
- **Pinned twice.** `attachCustomRule` records the netlist hash (and reverts if it differs from the one the owner
  reviewed) and `specHash = keccak256("circuitwill-rule-compiler/1\n" + canonical JSON of the rule)`. The rule's
  read-back text (≤ 280 bytes) goes into `CustomRuleAttached`.
- **Who it limits.** Each rule declares `appliesTo` (owner 1, agent 2, beneficiary 4) at attach time, stored in
  `customAppliesTo(uid)`. The compiled circuit allows anyone outside its `appliesTo`; the escrow uses the mask for the
  two checks below.
- **Compiler.** `frontend/lib/rule-compiler.js` turns the rule JSON into a netlist with fixed, tested code; no AI is
  involved. Facts the owner can switch on instantly can only be *required*, never forbidden: `payee_trusted`,
  `payee_paid_before` and `confirmed` accept `is: true` only, and `payee_known` and `caller` are not offered
  (otherwise removing a recipient or naming a helper would loosen a rule without the delay). `circuits/custom/build.mjs` builds the example rules, and the tests check every compiled circuit against
  a plain reference evaluator.
- **Beneficiary.** An optional third role that can only withdraw through custom rules (for example "after 180 days
  without a check-in, up to 500 a month"). Unless some attached custom rule limits the beneficiary (`appliesTo`
  includes 4), it is always blocked (`NO_CUSTOM_RULE`).

## Event and re-evaluation format

Each decision emits, in order: one `CircuitEvaluated` per attached circuit, then `Decision`, then `PaymentAllowed`
or `PaymentBlocked`, then `ConfirmationConsumed` if an allowed transfer used a confirmation. Enums are encoded as
`uint8` in the ABI.

```solidity
event CircuitEvaluated(uint256 indexed decisionId, uint256 indexed index, uint8 kind, address processor,
                       uint256 circuitId, bytes32 netlistHash, bytes input, uint8 status, bytes output);
event Decision(uint256 indexed decisionId, uint8 indexed action, bool indexed allowed, address proposer, address to,
               uint256 amount, uint32 day, uint256 spentTodayBefore, uint256 spentTodayAfter, uint8 reason,
               string memo, bytes32 recordHash);
event PaymentAllowed(uint256 indexed decisionId, uint8 indexed action, address indexed to, uint256 amount);
event PaymentBlocked(uint256 indexed decisionId, uint8 indexed action, address indexed to, uint256 amount, uint8 reason);
event ConfirmationConsumed(uint256 indexed decisionId, bytes32 indexed paymentHash, address indexed to, uint256 amount,
                           uint256 nonce);
```

The Phase 1 event signatures are unchanged. New `kind` values were appended; existing values were not renumbered.

| Enum | Values |
|---|---|
| `kind` | 0 NONE, 1 DAILY_CAP, 2 WHITELIST, 3 CONFIRMATION, 4 FREEZE |
| `action` | 0 PAYMENT, 1 WITHDRAWAL |
| `status` | 0 NOT_EVALUATED (inputs out of range), 1 ALLOW, 2 DENY, 3 REVERTED (incl. out of gas), 4 MALFORMED_OUTPUT |
| `reason` | 0 NONE (allowed), 1 CIRCUIT_DENIED, 2 EVAL_FAILED, 3 INPUT_OUT_OF_RANGE, 4 NO_CIRCUITS, 5 INSUFFICIENT_BALANCE, 6 TRANSFER_FAILED |

When several circuits fail, `reason` follows a fixed priority: INPUT_OUT_OF_RANGE > EVAL_FAILED > CIRCUIT_DENIED.

`input` is exactly the byte string passed to `processor.eval(circuitId, input)`. `netlistHash` is
`keccak256(processor.netlist(circuitId))`, taken when the circuit was attached.

**On-chain commitment.** `decisionRecordHash(decisionId)` stores:

```
circuitsHash = 0x00…00
for each CircuitEvaluated in index order:
  circuitsHash = keccak256(abi.encode(circuitsHash, kind, processor, circuitId, netlistHash,
                                      keccak256(input), status, keccak256(output)))
recordHash = keccak256(abi.encode(escrow, chainId, decisionId, action, proposer, to, amount, day,
                                  spentTodayBefore, allowed, reason, keccak256(bytes(memo)), circuitsHash))
```

**To re-evaluate a decision** (anyone, read-only):

1. Get the transaction's logs, for example with `cast receipt <txHash> --rpc-url https://rpc.xlayer.tech`.
2. Decode each `CircuitEvaluated` data:
   `cast abi-decode --input "f(uint8,address,uint256,bytes32,bytes,uint8,bytes)" <data>`.
3. Re-run each circuit on its recorded input:
   `cast call <processor> "eval(uint256,bytes)(bytes)" <circuitId> <input> --rpc-url https://rpc.xlayer.tech`.
   The result must equal `output`, and bit 0 decides allow or deny. The decision is allowed only if every circuit
   returned 1 (and then balance and transfer succeeded, see `reason`).
4. Check that each circuit is unchanged:
   `cast keccak $(cast call <processor> "netlist(uint256)(bytes)" <circuitId> --rpc-url …)` must equal `netlistHash`.
   You can also simulate the netlists offline with `circuits/lib/tap02.mjs`.
5. Check that the inputs match the summary (`Decision.amount`, `spentTodayBefore`):
   - Daily Cap: bytes 0–3 = `amount`, bytes 4–7 = `spentTodayBefore`, bytes 8–11 = the cap in force.
   - Payee Whitelist: read the 13 bytes as a little-endian integer `w`; `(w >> 17) & 0xffffffff` = `amount`.
     `w & 1` is is_saved, `(w >> 1) & 0xffff` age_hours, `(w >> 49) & 0xffffffff` trial_limit,
     `(w >> 81) & 0xffff` cooling_off_hours. `PayeeSet` events give the payee's `firstSeen`.
   - Confirmation: bytes 0–3 = `amount`, bytes 4–7 = the threshold in force, byte 8 = confirmed. A confirmed `1`
     is backed by a `PaymentConfirmed` event for `hashPayment(to, amount, nonce)` within the last hour, and by a
     `ConfirmationConsumed` event when the payment went through.
   - Freeze: `0x01` means frozen; it matches the last `FrozenSet` event before the decision.
6. Recompute `recordHash` from the event fields and compare it with `decisionRecordHash(decisionId)` on the escrow.

`test_thirdPartyCanReEvaluateFromEvents` (one circuit) and `test_thirdPartyReEvaluatesMultiCircuitDecisions` (four
circuits, five decisions, parameters changed afterwards) perform these steps from recorded logs. The dashboard's
**Re-evaluate** button and `node frontend/scripts/reevaluate.mjs <txHash> [rpc]` perform all six steps from a
transaction hash (see [Frontend](#frontend-dashboard)).

## Mainnet deployment (2026-11-30)

Live on X Layer mainnet (chain 196). Everything was done from the dashboard in a browser wallet, with no scripts:
the one-time **Publish the rule circuits** screen, then **Create a CircuitWill**, then two payments.

| What | Address |
|---|---|
| TapeOut processor (CPU "CircuitWill", symbol CWILL) | [`0x099004AAf7142FB7AD849C4714Cf943583Bca773`](https://www.oklink.com/x-layer/evm/address/0x099004AAf7142FB7AD849C4714Cf943583Bca773) |
| Circuit ids | Daily limit **1** (447 NAND), Trusted recipients **2** (237), Approval **3** (160), Freeze **4** (1) |
| CircuitWill escrow | [`0xE53DCc900Cb3b87Ea2052247A5f9d1fFf2aD3968`](https://www.oklink.com/x-layer/evm/address/0xE53DCc900Cb3b87Ea2052247A5f9d1fFf2aD3968) (created in block 77,272,011) |
| Key contract (CircuitWillKey) | [`0xc6A10Aaf1504EBeB386EAD24436Cb66c38297EDB`](https://www.oklink.com/x-layer/evm/address/0xc6A10Aaf1504EBeB386EAD24436Cb66c38297EDB), key **#1** |
| Owner (key holder) | `0x57D1d4DC4e3F05f68ffe78D61193558e0EC71961` |
| Verified source | Sourcify exact match (creation and runtime bytecode, metadata included) for the [escrow](https://repo.sourcify.dev/196/0xE53DCc900Cb3b87Ea2052247A5f9d1fFf2aD3968) and the [key contract](https://repo.sourcify.dev/196/0xc6A10Aaf1504EBeB386EAD24436Cb66c38297EDB), verified 2026-12-01 from this repository's `contracts/` with `forge verify-contract --verifier sourcify` |

Rules set at creation: daily limit 1 USDT0; trusted recipients `0x2f0A2e33CaE1B92f37d076a6c051C5C790D35AeB` and the
owner, others get at most 2 USDT0 after 24 hours; approval needed above 0.5 USDT0; freeze available.

| Step | Transaction |
|---|---|
| Allow the 0.1 BEM CPU fee, create the CPU | [`0xd7237485…`](https://www.oklink.com/x-layer/evm/tx/0xd7237485ff874f0391ad94d703c3e38bf88be83043a9494876f623a048abd955), [`0x57c1324a…`](https://www.oklink.com/x-layer/evm/tx/0x57c1324a82b223935f8e825745f81095d34a9c22e03a1d4ef21c99a04b977f93) |
| Allow the 0.01 BEM NAND fee, mint 845 NAND | [`0x7e9003fe…`](https://www.oklink.com/x-layer/evm/tx/0x7e9003fe790c6a6a65683d0322b96bbba270d465b0031f086f61b58c714eb72e), [`0x122a3368…`](https://www.oklink.com/x-layer/evm/tx/0x122a3368b350f5ca0657d2cc42d5098d0c1a73f8fc347023eb8a06d5b5a504d2) |
| Tape out circuits 1 to 4 (0.0013 OKB each) | [`0x11025c7f…`](https://www.oklink.com/x-layer/evm/tx/0x11025c7f2d34e5fe1c7954048e18ea99fde80a2d361124bfa79360c20c72357d), [`0x63a04a7c…`](https://www.oklink.com/x-layer/evm/tx/0x63a04a7c4d30a063a5b56691f716072c5941ba0a3ddf5fe8a2efce3389ff3ab3), [`0xc502d08c…`](https://www.oklink.com/x-layer/evm/tx/0xc502d08ca4062e868f75b4f9453cfac68a0d3815f95e9a90d47819fe1d8bfa4d), [`0x312ddf42…`](https://www.oklink.com/x-layer/evm/tx/0x312ddf426659200d74b1c0063d5212c6aba89d454ccb9a4e7280873f8c3f36bf) |
| Deploy the key contract, mint key #1 | [`0x86634939…`](https://www.oklink.com/x-layer/evm/tx/0x866349393497d85309e5d897702b90ebb6c2aa13db020b1255124b441dafafc1), [`0x43cac525…`](https://www.oklink.com/x-layer/evm/tx/0x43cac525575373c051496bd596ebf5363d10f89ef945d4e4865d6c9d9611f8d1) |
| Deploy the escrow | [`0xae058d2d…`](https://www.oklink.com/x-layer/evm/tx/0xae058d2d111bed537d53e91d3c8f2ca2180278111fbc8b466f5f6aa5d1915efe) |
| Set the rules and attach the four circuits (10 calls) | [`0x75eb359a…`](https://www.oklink.com/x-layer/evm/tx/0x75eb359a2e6c6258193ac104651f353e17e763649be459889e3a2d595f532645) to [`0x0fcde199…`](https://www.oklink.com/x-layer/evm/tx/0x0fcde19942ae06412320410fb5b37165c33fad82460cbc0bcf395adc63315cb4) |
| Fund 1.5 USDT0 | [`0x82bfe2b8…`](https://www.oklink.com/x-layer/evm/tx/0x82bfe2b8732cb0ac1fe407fc8a2a67b0d2d1b098b830ef3dfd9bdb7b1af4c66d) |
| **Decision #1: 1.2 USDT0 blocked** (Daily limit and Approval said no) | [`0x2f7248a9…`](https://www.oklink.com/x-layer/evm/tx/0x2f7248a97a1f87de63b038bdf7ae3baffdd44ef6df262965afee77957f40fe40) |
| **Decision #2: 0.4 USDT0 sent** (all four said yes) | [`0x4b6416a7…`](https://www.oklink.com/x-layer/evm/tx/0x4b6416a7200319dfbf40baa3c241799fabdf08d84d05ccda0b356235788f9d2b) |

Each tapeout was checked on chain by the setup screen (pinout, gate count and netlist keccak). The escrow's
`decisionRecordHash` is `0xe2547034…6af2` for decision 1 and `0xb0f1c8a7…f7ef` for decision 2. Two earlier key
contracts (`0x1A542043…907b`, `0x39390Db5…ddEA`) were deployed when the wizard misread a wallet receipt; they are
unused. Fees paid: 0.11 BEM and 0.0052 OKB, plus gas.

Live findings that changed the dashboard: a wallet returned a deploy receipt without `contractAddress` (receipts are
now re-read from the page's RPC), and X Layer's public RPC refuses `eth_getLogs` over about 100 blocks and batches
over 10 calls (history is read with `lib/logscan.js`, which skips block ranges where the escrow's counters and the
key holder's nonce did not change).

## Scripted deployment (rehearsed locally only)

The live set above was published from the dashboard. The Foundry scripts do the same from the command line; they
were rehearsed only on local anvil forks of X Layer (all 25 checks passed on 2026-11-20), never broadcast to X Layer.
Cost of a full set, from live fee reads: about 0.0055 OKB (0.0052 of it the four tapeout fees) and 0.11 BEM, plus gas.

| Item | Value / how to get it |
|---|---|
| Network | X Layer mainnet, chain 196, RPC `https://rpc.xlayer.tech` |
| Token | USDT0 `0x779Ded0c9e1022225f8E0630b35a9b54bE713736` (6 decimals) |
| TapeOut factory | `0x1f09DAeFA827f02CBb40967cc91b259763760761` (for the `isCPU` check; `0x0` disables it) |
| TapeOut CPU (processor) | Reuse `0x099004AAf7142FB7AD849C4714Cf943583Bca773` (ids 1 to 4), or create your own: 0.1 BEM `deployFee`, then 845 NAND (447 + 237 + 160 + 1) |
| Circuit ids | One per circuit from `script/TapeOutCircuit.s.sol` (`CIRCUIT=daily-cap`, `payee-whitelist`, `confirmation`, `freeze`); each tapeout costs 0.0013 OKB `TAPEOUT_FEE` |
| Controller NFT | `CircuitWillKey` (non-burnable, non-upgradeable). `Deploy.s.sol` deploys one, or reuses `CIRCUITWILL_KEY`, and mints a fresh id per escrow. TapeOut circuit NFTs are not used as controllers: a circuit can be shared by many escrows, and its contract is owner-upgradeable |
| Daily cap | `DAILY_CAP`, base units, ≤ 4294967295 (for example `50000000` = 50 USDT0) |
| Whitelist | `WHITELIST_CIRCUIT_ID`, `TRIAL_LIMIT` (base units), `COOLING_OFF_HOURS`, `SAVED_PAYEES` (comma-separated). Save the controller's own wallet too, or withdrawals to it are treated as a new payee |
| Confirmation | `CONFIRMATION_CIRCUIT_ID`, `CONFIRMATION_THRESHOLD` (base units) |
| Freeze | `FREEZE_CIRCUIT_ID` |
| Agent key | `AGENT`, optional address |
| Deployer | A keystore account funded with OKB for gas (`--account`). Never put keys in files |

```powershell
cd contracts; $env:TAPEOUT_CIRCUITS = "<circuits address>"; $env:CIRCUIT = "payee-whitelist"; forge script script/TapeOutCircuit.s.sol --rpc-url xlayer --account <keystore>
```

```powershell
cd contracts; $env:TAPEOUT_CIRCUITS = "<circuits address>"; $env:DAILY_CAP_CIRCUIT_ID = "<id>"; $env:DAILY_CAP = "50000000"; $env:WHITELIST_CIRCUIT_ID = "<id>"; $env:TRIAL_LIMIT = "5000000"; $env:COOLING_OFF_HOURS = "24"; $env:SAVED_PAYEES = "<addr1>,<addr2>"; $env:CONFIRMATION_CIRCUIT_ID = "<id>"; $env:CONFIRMATION_THRESHOLD = "20000000"; $env:FREEZE_CIRCUIT_ID = "<id>"; forge script script/Deploy.s.sol --rpc-url xlayer --account <keystore>
```

Both commands only simulate. Add `--broadcast` only when you intend to spend real funds. `Deploy.s.sol` sets each
circuit's parameters before attaching it.

**Local rehearsal.** `script/rehearse-anvil.ps1` creates a CPU, mints NAND, runs `TapeOutCircuit.s.sol` for all four
circuits and `Deploy.s.sol`, then makes an allowed payment, a blocked unconfirmed payment, a confirmed payment and a
frozen withdrawal with real USDT0 logic. It refuses any RPC other than `127.0.0.1`/`localhost`, impersonates
accounts (no keys), and writes to `*-rehearsal/` folders so nothing looks like a real deployment record.

```powershell
anvil --fork-url https://rpc.xlayer.tech --retries 20 --fork-retry-backoff 1500 --compute-units-per-second 50
```

```powershell
cd contracts; powershell -ExecutionPolicy Bypass -File script/rehearse-anvil.ps1
```

**Gas** (real TapeOut on a fork): eval ≈ 1.07M (Daily Cap), 0.59M (Whitelist), 0.41M (Confirmation), 0.03M
(Freeze), including call overhead. With all four attached, an allowed `proposePayment` that consumes a confirmation
used ≈ 2.32M gas and a blocked `withdraw` ≈ 2.23M. Fund the escrow with a plain USDT0 `transfer` to its address.

**Gas estimation works.** Wallets, agents and `cast send` can rely on `eth_estimateGas` for `proposePayment` and
`withdraw`. A limit too low for any circuit reverts with `InsufficientGas` instead of being recorded as a blocked
decision, so the estimate is the lowest limit at which every circuit is evaluated in full: ≈ 2.43M for a 10 USDT0
payment with all four circuits on the fork (`test_fork_estimatedGasIsEnoughWithFourCircuits`).

## TapeOut: what is verified and what is not

TapeOut has no official ABI or specification that this project could find. Each fact below is labelled: **[live]**
read-only calls to X Layer mainnet (2026-11-19 and 2026-11-20) or the mainnet deployment of 2026-11-30; **[fork]**
`contracts/test/fork/TapeOutFork.t.sol` and the anvil rehearsals on local forks of X Layer.

| Interface CircuitWill depends on | Evidence |
|---|---|
| `eval(uint256 id, bytes inputs) view returns (bytes)` | [live] selector `0x934d06ea`; called by the live escrow for every decision |
| Bit packing: bit *i* = `(byte[i>>3] >> (i&7)) & 1` | [live] TapeOut's own XOR circuit returned `0x00,0x01,0x01,0x00` for `0x00..0x03` |
| Netlist NAND element `0x00 a:u24 b:u24`; signals 0 = const0, 1 = const1, 2..1+nIn = inputs; outputs = the last nOut signals | [live] decoding TapeOut's own netlist; [fork] and [live] our four circuits taped out and evaluate as the reference simulator says |
| `circuitInfo(id)` returns `(nIn, nOut, nState, gateCount)` | [live] `(96,1,0,447)`, `(97,1,0,237)`, `(65,1,0,160)`, `(1,1,0,1)` for ids 1 to 4 |
| `netlist(id)` returns exactly the submitted bytes | [live] the setup screen checked the keccak of all four |
| Input counts that are not a multiple of 8 (97, 65, 1) are accepted and evaluated LSB-first | [fork] and [live]. Non-zero padding bits were not tested (the escrow always sends zeros) |
| Tapeout burns one NAND (ERC-1155 id 0) per element; `tapeout` needs `msg.value == TAPEOUT_FEE()` = 0.0013 OKB | [live] 845 minted, 845 burned for the four circuits |
| `createCPU` pulls `deployFee()` = 0.1 BEM; `mint` pulls `protocolFee()` = 0.01 BEM per call (not per NAND) | [live] and [fork]. Community docs describe an OKB fee instead; the chain wins |
| Factory `isCPU(address)` | [live] the escrow's attach check passed |
| A starved eval behind the beacon proxy reverts with the 1/64 it kept back (EIP-150) | [fork] `TapeOutEval` treats a failure after 15/16 of the limit as out of gas |

**Not verified.** TapeOut is unaudited and its contracts are upgradeable by their owner (`isSealed() == false`), so
`eval`, fees and NFT behaviour can change; the escrow records the netlist hash at attach time and every input and
output in events, but cannot prevent an upgrade. `step` (sequential circuits) is not used. A TapeOut circuit explorer
link format and DeWEB publishing on X Layer are undocumented, so the dashboard links to OKLink and is hosted on Vercel.
On a fork, anvil's default dev accounts carry EIP-7702 code on X Layer and cannot receive ERC-1155 mints: use fresh
addresses.

**How the escrow isolates this.** All TapeOut assumptions live in `contracts/src/interfaces/ITapeOut.sol` (`eval`,
`circuitInfo`, `netlist`, `isCPU`) and `contracts/src/libraries/TapeOutEval.sol`, the only code that calls `eval`. It
uses a raw `staticcall` with a gas limit, copies at most 96 bytes of return data and requires exactly
`abi.encode(bytes)` with a 1-byte output. Anything else (revert, out of gas, no code, wrong length, garbage) becomes
a `REVERTED` or `MALFORMED_OUTPUT` status, recorded as a blocked decision. If TapeOut changes its ABI, only these
two files change.

## Frontend dashboard

`frontend/` is a static page with no build step and no runtime dependencies (ethers 6.13.4 is vendored). It is hosted
on Vercel at <https://circuitwill.vercel.app/> (`vercel.json` redirects `/` to `/frontend/`; `.vercelignore` publishes
only `frontend/` and `circuits/lib/`, without `local-config.json`, `serve.mjs`, `scripts/` or `test/`). It created and runs the live
mainnet will.

The page is built for first-time users: plain language first, contract details on request.

| Screen / tab | What it does |
|---|---|
| Welcome | What a CircuitWill is, an example will (labelled "Example"), how it works in three steps, and common questions (who can change rules, the key, the AI helper). **Connect wallet**, or **View a CircuitWill** without a wallet (`?escrow=<address>&from=<block>` also opens any will read-only). The network is chosen automatically and shown in the top bar; the network choice and developer mode sit under **Network settings** in the footer |
| Start | **Create a CircuitWill**, open one by address, or reopen one of **Your CircuitWills**: found from the chain on any device (`lib/discover.js` reads the wills and key contracts at the wallet's own deploy addresses), cached per wallet, plus the ones this browser opened before |
| Create (3 steps) | 1. Rules as sentences with switches ("Up to [50] USDT0 can leave per day"). 2. Optional AI helper (agent). 3. Review, the number of wallet approvals, and a live checklist while it runs. It deploys `CircuitWillKey` (or reuses one), mints the key NFT to your wallet, deploys `CircuitWillEscrow`, sets each circuit's parameters, then attaches it (same order as `Deploy.s.sol`), then sets the agent. Processor and circuit ids come from the official set (`OFFICIAL` in `app.js`, the mainnet set published on 2026-11-30) or `local-config.json`; otherwise they are entered under **Advanced: token and circuits** |
| Header | Will address, your role (**Owner**, **AI helper** or **View only**) with what that role can do, and a banner with **Unfreeze** while frozen |
| Overview | Balance and **Add money** (a plain USDT0 `transfer`), spent today against the daily limit with time to reset, the rules in force as sentences, recent payments |
| Send | `proposePayment(to, amount, memo)` for the owner or the active agent, with trusted recipients as one-click chips. While you type, a **Preview** card shows what each rule would answer, today's spending and the balance after the payment, and one verdict line (see [Payment preview](#frontend-dashboard) below). Above the approval amount it says the owner must approve this exact payment, and gives the owner an **Approve this payment** button (`confirmPayment`). **Withdraw** for the owner. The result says *Payment sent* or *Payment blocked* and, per rule, why, read from the recorded circuit inputs (for example "Today's spending would reach 60 USDT0, over the 50 USDT0 daily limit"). A blocked payment keeps its details so it can be approved and sent again |
| Rules | One card per rule: on/off, the setting as a sentence, change it, turn it on (`attachCircuit` from the official set) or off (`detachCircuit`). Trusted recipients (trust, stop trusting, remove, add), approvals for one exact `(to, amount)` (approve, cancel, check), freeze/unfreeze, AI helper (add, change, remove). Owner only; others see the rules read-only |
| Rules → Custom rules | Three steps. **Pick a rule**: six ready-made cards (`frontend/lib/rule-templates.js`: AI helper allowance, weekly budget, safety cushion, working hours, only people paid before, if I go quiet), each a sentence with one to three blanks, or **Something else**: a sentence turned into a rule by an offline drafter. **Fill in the blanks**. **Check and publish**: the rule read back in plain English, examples at each limit with what the compiled circuit answers, and the X-ray; tick "This says what I mean", then publish (mint NAND if needed, tape out, verify the netlist hash, `attachCustomRule`). A closed **Advanced** section holds the full form, the JSON, drafting with Claude (`claude-opus-5-5`, structured output, the owner's own API key kept in memory only and sent only to `api.anthropic.com`; the AI sees only the sentence), gate count, processor and circuit id. Parts a sentence asks for that cannot be enforced are listed as "We can't enforce this part". Also: **Suggest rules from my history** (local, opt-in, tighten-only, at least 8 payments over 5 days, never reads memos), check-in, and the beneficiary |
| Rules → Waiting changes | Loosening changes waiting out the delay, with when they can be applied, **Apply** once ready and **Cancel** |
| History | Every `Decision` (from the `from` block, or the last 10,000 blocks) as *Sent* / *Blocked* with a one-line reason; expand for each rule's answer, **Verify this decision** (re-evaluation), **See the circuits work** (Circuit X-ray, below) and the technical record |
| Advanced | Contract addresses, attached circuits with processor, id and netlist hash, attach a custom circuit, `evalGasLimit`, and the transaction log with gas |
| Footer | "Circuits make the final decision", **Verify any decision** by transaction hash (any escrow), **Network settings** |

Rules the page follows:

- **It never decides.** Allowed/blocked comes only from the escrow's `Decision` event, and the page says the answer
  is final. There is no override, retry-until-allowed or memory input. The per-rule explanations of a decision are
  read from the inputs the escrow recorded for it. The payment preview on the Send tab is labelled **Preview** ("the
  blockchain makes the final decision when you send"), never disables **Send payment**, and is never shown as the
  result: after sending, the recorded decision is. The "needs approval" note on the Send tab only compares the
  typed amount with the approval amount and points to the approval step; the circuit still decides. Optional Walrus Memory
  hints are display-only text beside the form (see [Walrus Memory](#walrus-memory-optional-off-by-default)).
- **Gas from `eth_estimateGas`.** Every transaction is sent with the estimate + 10%. Because an underfunded eval
  reverts with `InsufficientGas` instead of being recorded, the estimate is enough for every circuit; extra gas
  cannot change an outcome (each eval is capped at `evalGasLimit`). A revert is shown in plain words (for example `NotController`: "Only the owner of this CircuitWill … can do this"); the transaction log in Advanced keeps the details.
- **Limits enforced before sending.** USDT0 amounts are parsed as exact 6-decimal values (no floating point) and
  rejected above 4,294.967295 USDT0 (`2^32-1` base units). Cooling-off ≤ 65535 h, `evalGasLimit` 100,000 to
  30,000,000, memo ≤ 256 UTF-8 bytes.
- **Re-evaluation is read-only.** From the transaction receipt it re-runs TapeOut `eval` on each recorded input and
  compares the output, checks `keccak256(netlist)` against `netlistHash`, simulates the fetched netlist offline with
  `circuits/lib/tap02.mjs`, checks the packed amount / `spentToday` against the `Decision`, checks that `reason`,
  `allowed` and `spentTodayAfter` follow from the circuit statuses, and recomputes `recordHash` (compared with the
  event and with `decisionRecordHash(decisionId)`). REVERTED or MALFORMED_OUTPUT circuits are reported as not
  replayable. A mismatch is reported; nothing is written.

**Circuit X-ray.** In an expanded History row, **See the circuits work** shows one picker entry per rule that was
evaluated (the blocking one first). For the chosen rule it reads `netlist(circuitId)` and `circuitInfo(circuitId)` from
the recorded processor (view calls), checks `keccak256(netlist)` against the recorded `netlistHash`, and re-runs the
netlist in the browser on the recorded `CircuitEvaluated` input bytes, with the same TAP-02 NAND semantics as
`circuits/lib/tap02.mjs`. It then draws every gate: input bits on the left (labelled amount, spent today, daily limit
and so on; the field boundaries are derived from `decodeCircuitInput`), one bit position per row, stages as lanes
(Daily Cap: *Add* 285 gates → *Compare* 161 → *Result*), and the output bit on the right. Lit wires and gates are 1,
dim ones are 0; the signal lights up left to right by gate depth (instant with `prefers-reduced-motion`). Tap a gate
or input dot to see its inputs and output; zoom with − / Fit / +. A plain-English caption explains the stages with
the recorded values. If the computed bit differs from the recorded output the panel says **Mismatch** in red; if the
netlist hash differs it warns that the circuit changed. It only explains: the recorded decision is final. The drawing
lives in `frontend/lib/xray.js` (`buildXray` from netlist + input bytes, `mountXray` to draw), so it can be reused on
other inputs; `test/xray.test.mjs` checks it against `tap02.mjs` on all four circuits.

**Payment preview.** On the Send tab, for the owner or the active AI helper, once the recipient and amount are valid
(400 ms after the last keystroke), the page works out what the will's circuits would answer, without a transaction or
a wallet prompt. It reads the escrow with view calls only (`circuits`, `spentToday`, `lastResetDay`, `dailyCap`,
`payees(to)`, `trialLimit`, `coolingOffHours`, `confirmationThreshold`, `currentPaymentHash` → `confirmations`,
`controller`, `frozen`, `balance`) and builds each circuit's input bytes the way `_execute` / `_evaluate` do
(`frontend/lib/preview.js`): spent today resets to 0 when the UTC day (`timestamp / 86400`) differs from
`lastResetDay`; payee age is whole hours `(now - firstSeen) / 3600`, 0 for an unknown payee, capped at 65535; a
confirmation counts while `now <= expiresAt` and only if given by the current controller; the packing is bit for bit
that of `contracts/src/libraries/*Packing.sol`, and a value that does not fit gives NOT_EVALUATED. `now` is the
pending block's timestamp when the node reports one (anvil does; its clock can differ from this computer's), otherwise
the latest block's. Each circuit's netlist is read from its processor (`netlist`, `circuitInfo`), checked against the
attached `netlistHash` (a mismatch makes that rule and the verdict "can't preview"), and run in the browser with the
X-ray evaluator. Statuses combine like `_worse`, then the balance check. The card shows:

- one line per rule: *Would pass* / *Would block* with the reason in the History wording ("Today's spending would
  reach 52 USDT0, over the 50 USDT0 daily limit (37 already spent).");
- today's spending after the payment against the daily limit ("37 of 50 USDT0 used today after this payment", or
  "Today stays at …" when it would be blocked) with a meter, and the money left in the will;
- one verdict line ("This payment would be blocked: above 20 USDT0 it needs your approval first."). When the Approval
  rule is the only blocker the owner gets the same **Approve this payment** button as before (the AI helper is told to
  ask the owner), and after approving the preview turns to *would go through*;
- notes when a new UTC day has started, or when midnight, the end of a recipient's waiting time or an approval's
  expiry is under 2 minutes away (the answer may change by the time you send);
- **See the circuits**: the Circuit X-ray on the simulated inputs, one picker entry per rule, worded "would be".

It refreshes on every edit, after each refresh of the will (for example after sending or approving), and every 30 s
while the Send tab is open. Viewers see no preview. `test/preview.test.mjs` checks the packing against the README
pinout tables pin by pin and against the circuit builders' `pack*Inputs`, the day rollover and hour rounding at
their boundaries, the confirmation rules, and the simulated answers on the real netlists against each circuit's
formula.

*Verified on 2026-11-22* on the local anvil fork, owner and AI helper, comparing the preview's verdict, each rule's
answer and each circuit's input bytes with the `CircuitEvaluated` logs of the decision recorded after pressing Send:

| Decision | Case | Preview | Recorded | Input bytes |
|---|---|---|---|---|
| #7 | frozen, 1 USDT0 to a trusted payee | blocked: frozen | blocked (Freeze DENY) | identical |
| #8 | 1 USDT0 to a trusted payee | would go through, 12 of 50 used, 88 left | allowed, spent 12 | identical |
| #9 | 25 USDT0, above the 20 USDT0 approval amount | blocked: needs your approval (Approve offered) | blocked (Confirmation DENY) | identical |
| #10 | same, after **Approve this payment** in the preview | would go through, 37 of 50 | allowed, spent 37 | identical |
| #11 | 15 USDT0 with 37 spent | blocked: today's spending to 52, over 50 | blocked (Daily Cap DENY) | identical |
| #13 | 3 USDT0 to an address not on the list | blocked: not on your list yet | blocked (Whitelist DENY) | identical |
| #14 | 3.5 USDT0 to a payee added exactly 24 h earlier, next UTC day | would go through, new day note, 3.5 of 50 | allowed, spent 3.5 | identical |
| #15 | 2 USDT0 to a payee added 23 h 58 min earlier | blocked: added 23 h ago, close-call note | blocked (Whitelist DENY) | identical |
| #16 | AI helper, 25 USDT0 | blocked: needs the owner's approval | blocked (Confirmation DENY) | identical |
| #17 | AI helper, 2 USDT0 | would go through | allowed | identical |

(#12 was a test-harness timing slip, not a preview error. #14 and #15 used `evm_increaseTime`.) Also checked at 375 px
and in both themes.

*Verified on 2026-11-22* in the in-app browser on the local anvil fork (block 76,350,000; all transactions local): a
new will (cap 50, trial limit 5 / 24 h, threshold 20, freeze) funded with 100 USDT0 recorded #1 10 USDT0 to a trusted
payee (allowed), #2 60 USDT0 to a new address (blocked by Daily Cap, Whitelist and Confirmation), #3 1 USDT0 (allowed)
and #4 1 USDT0 while frozen (blocked by Freeze). All 16 X-rays (4 decisions × 4 circuits: 447, 237, 160 and 1 NAND)
computed the recorded output bit, with no netlist-hash warning, on desktop and at 375 px, in dark and light themes.

**Run it against a local anvil fork** (three terminals, from the repository root):

```powershell
anvil --fork-url https://rpc.xlayer.tech --fork-block-number 76350000 --retries 20 --fork-retry-backoff 1500 --compute-units-per-second 50
```

```powershell
cd frontend; powershell -ExecutionPolicy Bypass -File scripts/setup-anvil.ps1
```

```powershell
node frontend/serve.mjs
```

`setup-anvil.ps1` refuses any RPC that is not `127.0.0.1`/`localhost` and a chain other than 196. It creates a TapeOut
CPU, mints 845 NAND, tapes out the four circuits with `script/TapeOutCircuit.s.sol`, gives two fresh addresses
(owner, agent) OKB for gas and the owner 500 USDT0 (storage writes, test only), and writes their addresses and the
circuit ids to `frontend/local-config.json` (git-ignored, no keys). It does not create a will. Open
`http://127.0.0.1:5173/frontend/`: the page picks the local test network by itself. Press **Use the test owner account** on the welcome screen (or
pick another account under **Network settings** in the footer), then **Create a CircuitWill**.

**Network.** Users never have to type a server address. The page reads from:

| Where the page runs | Default network | Badge |
|---|---|---|
| Anywhere public (for example circuitwill.vercel.app) | X Layer, through `https://rpc.xlayer.tech` | **X Layer** |
| `localhost` / `127.0.0.1` with `frontend/local-config.json` present | the local anvil fork from that file | **Test network · not real money** |
| Any, with `?rpc=<url>` or **Advanced → Custom X Layer server** | that server, if it reports chain 196 | **X Layer · custom server** |

The local test network option and developer mode (test accounts via `anvil_impersonateAccount`, no key) appear only
when the page itself runs on `localhost` / `127.0.0.1`. `local-config.json` is read only there. Problems are
explained in plain words: "Can't reach X Layer right now…", "That server is not X Layer (it reports chain …)", or
"Can't reach the local test network… Is anvil running?". The badge then shows **Can't reach network** or
**Not X Layer**. The page waits up to 20 s for the public RPC and retries once, because the public RPC sometimes
takes more than 10 s to answer. Wallet transactions always go through the wallet, whichever network is used for
reading.

After changing a contract, regenerate the page's ABI and bytecode: `cd contracts; forge build`, then
`node frontend/scripts/build-artifacts.mjs`. Unit tests: `cd frontend; npm test`.

**Command-line re-evaluation** (same code as the button):

```powershell
node frontend/scripts/reevaluate.mjs <txHash> https://rpc.xlayer.tech
```

It exits 0 only if every check passed.

**Verified on 2026-11-20** in the in-app browser against anvil forked at block 76,350,000 (all transactions local):
the page created a will (key, escrow, cap 50, whitelist with trial limit 5 and 24 h cooling-off, threshold 20,
freeze, agent; 14 transactions), funded it with 100 USDT0, then:

| Decision | Who | Request | Circuits | Outcome |
|---|---|---|---|---|
| #1 | owner | 10 USDT0 to a saved payee | all ALLOW | allowed; balance 100 → 90, spent today 0 → 10. Estimate 2,455,039 gas, used 2,310,560 |
| #2 | agent | 60 USDT0 to the same payee | Daily Cap DENY (10 + 60 > 50), Confirmation DENY (60 > 20) | blocked, `CIRCUIT_DENIED`; the transaction succeeded, no funds moved, spent today stayed 10. Estimate 2,445,024, used 2,236,118 |

Re-evaluating both (button, transaction-hash form and CLI) passed all 26 checks each, including the recomputed
`recordHash`. With a tampered memo and Daily Cap input, the same check reported five failures (eval output, offline
simulation, packed amount, and both `recordHash` comparisons). A 5,000 USDT0 proposal was rejected in the form
before any transaction.

## Walrus Memory (optional, off by default)

An optional side feature: when you turn it on, the dashboard shows
**non-binding hints** next to the propose-payment form, such as how often a payee was allowed or blocked before, the
typical allowed amount, and your own notes about the payee. Circuits still make every decision. Memory never
supplies a circuit input, an escrow argument or any other value that reaches a contract, and it never fills in or
submits the form.

**SDK (checked against the official docs on 2026-11-20).** The official TypeScript SDK is
[`@mysten-incubation/memwal`](https://docs.wal.app/walrus-memory/sdk/quick-start) (Walrus Foundation docs; there are
unrelated third-party packages with similar names). Its default client is
`MemWal.create({ key, accountId, serverUrl?, namespace? })`, where `key` is an Ed25519 **delegate private key** and
`accountId` is a Walrus Memory account object on Sui, both generated at memory.walrus.xyz. The client offers
`remember(text)` (returns a job with `job_id`), `recall({ query, limit })` (returns `{ results: [{ text, distance }] }`,
where a smaller distance is a closer match) and `health()`. The managed relayers are `https://relayer.memory.walrus.xyz`
(Mainnet) and `https://relayer.dev.memwal.ai` (Testnet). Sources:
[Quick Start](https://docs.wal.app/walrus-memory/sdk/quick-start),
[Usage: Walrus Memory](https://docs.wal.app/walrus-memory/sdk/usage/memwal),
[Overview](https://docs.wal.app/walrus-memory/sdk/overview), and
[Production readiness](https://docs.wal.app/walrus-memory/sdk/production-readiness), which says to load these keys
"from a secret manager, never from source or logs".

**Why the browser uses a stub.** Every SDK call is signed with the delegate private key. This static page has no
backend, and shipping or typing that key into it would expose it, so the dashboard does not load the SDK. Instead,
`frontend/lib/memory.js` defines one adapter shape (the SDK's `remember` / `recall`) with two implementations:

| Adapter | Where | Status |
|---|---|---|
| `createStubAdapter` | browser dashboard | **STUB.** It stores memories in this browser's `localStorage`, scoped to the connected wallet and escrow. The page says "STUB … Not connected to Walrus" in the panel. |
| `createMemWalAdapter(MemWal, { key, accountId, serverUrl })` | agent side (Node), `frontend/scripts/memory-suggest.mjs <payee> [--note "…"]` | Written against the documented API and unit-tested with a fake `MemWal` class. **Not connected:** the package is not installed in this repository, there are no credentials, and it has never called a relayer. To use it, `npm install @mysten-incubation/memwal` and set `MEMWAL_PRIVATE_KEY`, `MEMWAL_ACCOUNT_ID` and optionally `MEMWAL_SERVER_URL` in the environment, never in a file. The script prints text hints only and has no wallet, RPC or contract access. |

**Using it.** Connect a wallet, open a will, and tick **Show suggestions from Walrus Memory** on the Send tab. The
setting is stored per wallet in this browser (`localStorage` key `circuitwill:walrus-memory:v1:<address>`) and is off
for any wallet that has not turned it on. A blue, dashed panel labelled "Suggestion · from memory · non-binding"
appears beside the form. It reads "Suggestion based on past behaviour. Your circuits make the final decision." and
updates as you type the **To** address. You still type and submit every field yourself.

**What memory stores.** After a decision is recorded on-chain, it stores a short summary in this form:
`CircuitWill payment of 10 USDT0 to 0x…: ALLOWED by circuits (decision #1).` It also stores any notes you type.
Payment memos are never stored.

**How the boundary is enforced** (`frontend/test/memory.test.mjs`, part of `npm test`):

- **Off means off.** `app.js` statically imports only `lib/memory-pref.js`, which reads one flag. `lib/memory.js` is
  loaded with a dynamic `import()` in a single function (`syncMemory`), after the flag is checked. With memory off,
  the browser never requests `lib/memory.js` and contacts no memory service.
- **No path to a contract.** `lib/memory.js` has no imports and no reference to ethers, contracts, `fetch`, `window`,
  `document`, `localStorage` (storage is injected) or any payment field id. It never queries the page, and it is
  given only the **To** input, which it reads. A fake-DOM test traps every write, `submit`, `click`, `focus` and
  `dispatchEvent` on that input and finds none. Hints are frozen `{ kind, text }` objects with no amount or address
  field.
- **Senders stay clean.** Every function in `app.js` that sends a transaction (`sendTx`, `deployContract`,
  `createWill`, `propose`, `withdraw`, `fund`, `saveRule`, `bind`) contains no memory reference. `propose()` takes its
  arguments from exactly the three form fields.
- **One-way learning.** Memory learns outcomes only after the fact, from a frozen `circuitwill:decision` event that
  `showDecisionResult` dispatches after the receipt. The event is dispatched only while memory is on.
- **The panel cannot submit the form.** It is an `<aside>` outside `<form id="propose-form">`, and its one button is
  `type="button"`. The toggle starts unchecked.
- **Failures change nothing.** A failing memory backend becomes an "unavailable" hint, and preference storage errors
  read as off.

### Success criterion: works with Walrus Memory turned off

- [x] **Works with Walrus Memory turned off** (handoff section 5, PRD section 11). With memory off, which is the
  default, the dashboard loads no memory module and makes no memory requests, and payments behave as in Phase 3. This
  was shown in the browser on the local anvil fork; see the record below. No contract or circuit changed in this
  phase.

**Verified on 2026-11-20** in the in-app browser against a fresh anvil fork of block 76,350,000 (all transactions
were local; `setup-anvil.ps1` taped out circuits 1 to 4). The dashboard created a new will with the same settings as
Phase 3 (14 transactions) and funded it with 100 USDT0.

| Step | Memory | Result |
|---|---|---|
| Fresh page, owner connected | off (default) | Toggle unchecked, note "Off (default)". Network log: `memory-pref.js` loaded, **no `lib/memory.js`**. `localStorage` empty |
| #1: owner, 10 USDT0 to the saved payee | off | **Allowed**, all circuits ALLOW. Balance 100 → 90, spent today 0 → 10. Estimate 2,454,362 gas, used 2,309,346 |
| #2: agent, 60 USDT0 to the same payee | off | **Blocked**, `CIRCUIT_DENIED` (Daily Cap DENY, Confirmation DENY). The transaction succeeded, no funds moved, spent today stayed 10. Estimate 2,444,530, used 2,235,355. Still no `lib/memory.js` request. The only hosts contacted were `127.0.0.1:5173` and `127.0.0.1:8545` |
| Re-evaluation of #1 and #2 (`reevaluate.mjs`) | n/a | Both report "Re-evaluation matches the record", including the recomputed `recordHash` |
| Agent turns memory on | on | `lib/memory.js` was requested only now. The panel shows the suggestion copy and "STUB … Not connected to Walrus". The pref key is stored for the agent's address only |
| Agent types the payee | on | Hint: "Memory has nothing about this payee yet …". Amount and memo stay empty, and nothing is sent |
| #3: agent, 5 USDT0 (typed by hand) | on | Allowed (balance 90 → 85). After the receipt, memory stored `CircuitWill payment of 5.000000 USDT0 to 0x3f40…: ALLOWED by circuits (decision #3).` with no memo |
| Agent types the payee again and adds a note | on | Hints: "1 earlier request(s) … allowed by circuits, 0 blocked", "Typical allowed amount … 5 USDT0", "Your note: …". The form fields other than **To** stay empty, there is no new activity entry, and decisions recorded stay at 3 |
| Reload, connect as owner, then as agent | per wallet | The owner is still off and `lib/memory.js` is not loaded. The agent is still on, and the hints come back from the stub |
| Agent turns memory off | off | Panel unmounted and hidden, flag removed, no console errors |

Decisions #1 and #2 match the Phase 3 record (same circuits, outcomes, balances and spent-today values; gas within
0.1%). No contract, circuit, ABI or artifact file was changed in this phase.

## Known limitations

- **Walrus Memory is a stub in the browser.** The dashboard's memory suggestions use a local `localStorage` stub,
  labelled as such on the page. The real SDK adapter (`createMemWalAdapter`, `scripts/memory-suggest.mjs`) is
  written against the documented API and tested with a fake client only: the package is not installed here and it
  has never talked to a Walrus relayer. See [Walrus Memory](#walrus-memory-optional-off-by-default).
- **Hosted on Vercel, not DeWEB.** The dashboard (<https://circuitwill.vercel.app/>) has created and run a real
  will on X Layer mainnet (see [Mainnet deployment](#mainnet-deployment-2026-11-30)); DeWEB hosting is not done (see below).
- **One ERC-20 per escrow.** Native OKB is not supported.
- **TapeOut trust.** TapeOut is unaudited and owner-upgradeable. An upgrade could change `eval`. The escrow records
  the netlist hash and every input/output, but cannot prevent this. See [TapeOut: what is verified](#tapeout-what-is-verified-and-what-is-not).
- **Fail closed can lock funds.** If the processor stops working, every transfer is blocked, withdrawals included,
  until the controller attaches a working circuit. With Daily Cap, at most `dailyCap` (≤ 4,294.967295 USDT0) can
  leave per UTC day.
- **The controller can still loosen rules, just not at once.** Unfreezing, raising the cap, saving a payee,
  detaching a circuit and similar changes wait `ruleDelay` (24 hours by default) and are public events while they
  wait, so the owner has time to notice and `cancelChange`. Confirming one exact payment still applies at once, and
  the controller can withdraw immediately within the rules in force. Someone holding a stolen controller NFT can also
  cancel the owner's changes and queue their own; the delay buys time to move funds out within the limits, not a veto.
- **Custom rules see only what the escrow knows.** Amounts, totals, times, the recipient list, who is paying and
  check-ins. A clause such as "only for groceries" cannot be enforced, and the dashboard says so instead of dropping
  it. Spending totals are escrow-wide (the owner's payments count too). Times are in a fixed UTC offset, with no
  daylight saving.
- **Custom rules only published on a local fork.** On 2026-11-24 a will was created in the dashboard on a local
  anvil fork of X Layer (block 76,708,363), and the "son" rule (172 NAND) was drafted offline, published and turned
  on from the builder: BEM allowance 46,393 gas, mint 100,199, tapeout 708,882, `attachCustomRule` 222,681. As the AI
  helper, 6 USDT0 was allowed (2,874,714 gas with five circuits) and 5 more was blocked by the custom rule alone
  (11 > 10), which **Verify this decision** confirmed. Turning the rule off went to **Waiting changes** for 1 day.
  Nothing was published on X Layer itself. The Claude drafter has only been tested with a fake `fetch`, never with a
  live API key.
- **Unknown payees.** A payee that was never added has age 0. With `coolingOffHours == 0` it can receive up to the
  trial limit.
- **One open confirmation per recipient.** Consuming a confirmation bumps that recipient's nonce, which invalidates any
  other confirmation for the same recipient (for example the same payee with a different amount). Re-confirm it.
- **Freeze without its circuit.** The freeze flag only acts through the Freeze circuit. `setFrozen(true)` reverts
  without one, but detaching the Freeze circuit while frozen lifts the freeze.
- **Circuit sizes.** Whitelist (237) and Confirmation (160) exceed the pinout document's targets (< 200, < 100); Daily
  Cap (447) exceeds < 150. Unsigned comparisons from 2-input NANDs cost about 5 gates per bit in these constructions.
- **Controller NFT hazards.** Do not transfer the controller NFT to the escrow's own address: no one could control
  it again. `safeTransferFrom` to the escrow reverts, but plain `transferFrom` does not. A burnable controller NFT
  would strand funds (`test_burnableControllerWouldStrandFunds`). Use `CircuitWillKey` or another non-burnable token.
- **Gas.** About 2.3M to 2.4M gas per call with four circuits on real TapeOut (fork). The starvation check is a
  heuristic: an eval counts as starved by the caller if it failed after using at least 15/16 of a limit below
  `evalGasLimit`. A circuit that reverts on purpose after burning that much would make an underfunded call revert
  instead of being recorded; with enough gas it gets its full budget and is recorded as REVERTED. A circuit that
  needs more than `evalGasLimit` (default 3M) is always recorded as REVERTED; raise it with `setEvalGasLimit`.
  The USDT0 transfer has no starvation check of its own: in the worst case it gets what is left of the 250k reserve
  (enough on the fork), and fails closed (`TRANSFER_FAILED`) if that is ever not enough.
- **Time.** The UTC day, payee age and confirmation expiry come from `block.timestamp` (the sequencer's clock).
- **Not recorded.** Requests that revert before a decision exists: unauthorized caller, zero amount, zero
  recipient, oversized memo.
- **Scripts only rehearsed locally.** The live deployment was made from the dashboard. `TapeOutCircuit.s.sol` and
  `Deploy.s.sol` ran only against local anvil forks; see [Scripted deployment](#scripted-deployment-rehearsed-locally-only).
- **No DeWEB hosting.** TapeOut's DeWEB contracts exist on X Layer, but publishing there is undocumented, so the
  dashboard is on Vercel.
- **Lint.** `forge build` prints lint notes (reentrancy-events and reentrancy-no-eth, which `nonReentrant`
  covers; calls-loop for the single `controller()` lookup of the confirmation circuit; uninitialized-local for
  variables assigned in assembly; byte-extraction and `uint64(block.timestamp)` casts; block-timestamp). They were
  reviewed and left as is.
