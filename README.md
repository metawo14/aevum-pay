# AevumPay — invoice payments in tUSD8 on Aevum Testnet

One complete stablecoin payment flow for the **Aevum Builder Challenge #1** (DoraHacks, $1,500 USDT).
A merchant creates an invoice, anyone pays it in **tUSD8** on Aevum Testnet (chain 44005) —
standard (approve + pay) or **gasless** (EIP-3009 signed authorization, relayed by anyone) —
and the `InvoicePaid` event is the on-chain receipt. A payee directory lets buyers confirm
who they are paying before they sign (Confirmation of Payee).

Live demo: **https://metawo14.github.io/aevum-pay/** (after Pages is enabled — see below)

## The problem

Small sellers and freelancers need to get paid in stablecoins without running a server,
without the buyer needing gas, and without the "pay 0.000001 and mark it paid" trick:
most checkout contracts let anyone mark any order paid for any amount, and front-running
a real buyer is trivial. AevumPay stores the invoice amount **on-chain**, so `pay` pulls
exactly the invoiced amount — underpayment is impossible by construction.

## How it works

```
merchant ── createInvoice(id, amount, dueAt, "Web design") ──► AevumPay
buyer    ── approve(AevumPay, amount) ──► tUSD8
buyer    ── payInvoice(id) ──► AevumPay ── transferFrom ──► merchant
         ── InvoicePaid(id, payer, merchant, amount)  ← the receipt

gasless: buyer signs ReceiveWithAuthorization off-chain
         relayer ── payInvoiceGasless(id, payer, sig) ──► AevumPay
         (the EIP-3009 nonce MUST equal the invoiceId, so a signature is
          bound to one invoice and cannot be replayed or redirected)
```

- **Invoice payments** track. Amount, due date and description live on-chain.
- **Confirmation of Payee**: `registerPayee(name)` / `payeeOf(name)` — a name → address
  directory in the contract, so the buyer checks the merchant before signing.
- **Gasless (EIP-3009)**: the buyer signs off-chain; anyone relays. The authorization
  recipient is the contract itself, so the signature cannot be front-run into a plain transfer.
- **Receipts**: `InvoicePaid` events, read in 1,000-block chunks (Aevum's `eth_getLogs` limit).

## Contracts (Aevum Testnet, chain 44005)

| Contract | Address |
| --- | --- |
| tUSD8 (challenge token, 6 decimals) | `0x456569838f1d43009A91ebA4263147Afd7233483` |
| AevumPay | *TBD — set after funding + deploy (see below)* |

Explorer: https://explorer-test.qday.info (contract verification is not working on the
explorer yet, so addresses + the exact commit below are the proof instead).

### Verified on a local fork of Aevum (29 Nov 2026)

The same bytecode, deployed to a local anvil fork of the real chain with the real tUSD8:

| Item | Value |
| --- | --- |
| AevumPay (fork, chain 440050) | `0xDdA52c4971FF553fD5cA815b5A16123da62F5545` |
| Deploy tx | `0x0b0eced24c5ebbe337bbc3c491f62af83bff63ae31588a3185de64527641161e` |
| Deploy gas | 1,019,136 (~0.001 tQDAY at 1 gwei) |
| Deployer | `0x37D7F5188C760C710f2c66f42dA3247Fa3A2AC44` |

End-to-end run on the fork (scripts/e2e.mjs, all green): create invoice → approve →
pay 10 tUSD8 → balances verified → payee registered → second invoice paid **gasless**
via a third-party relayer → cancelled invoice cannot be paid → 2 `InvoicePaid`
receipts read back from events.

Example txs (fork): pay `0xbf5e3a26779ff4d82edc8e0c0fd8e9b61e11f5a16bf3bfec84aad69d5a7a9587`,
gasless pay `0xafc690cd8815eddf06d6960bbed2da61f53bd0c5e07a1869e140c24c0a2a8bdf`.

## Run it

Prerequisites: Node 22+, Foundry (`forge`, `cast`, `anvil`).

```bash
git clone https://github.com/metawo14/aevum-pay.git
cd aevum-pay
```

### 1. Contracts — test

```bash
forge build
forge test --no-match-contract AevumPayForkTest   # 19 unit tests (mock tUSD8)
forge test --fork-url https://rpc-test.qday.info --match-contract AevumPayForkTest
                                    # 3 tests against the REAL tUSD8 on Aevum
```

### 2. Web app — local

```bash
cd docs && python3 -m http.server 8080   # open http://127.0.0.1:8080
```

Connect MetaMask, switch to Aevum Testnet (the app offers to add chain 44005).
Create an invoice, copy the share link (`#pay=<invoiceId>`), pay it from another
account — standard or gasless.

### 3. Deploy to Aevum Testnet

You need a test wallet funded with tQDAY (gas) + tUSD8 (test payments):

- Web faucet https://faucet.qday.info — 5 tQDAY per claim, once / 24h / address.
  The recipient must hold ~0.0001 ETH (or 1 USDT / 1 USDC) on Ethereum mainnet.
- Discord `/faucet` (QDay Discord, #faucet) — 1 tQDAY + 5 tUSD8, no mainnet check.

```bash
# never commit a key; use an env var
export AEVUM_DEPLOYER_KEY=0x...
forge script script/Deploy.s.sol --rpc-url https://rpc-test.qday.info --legacy --broadcast
# or: node scripts/deploy.mjs --rpc https://rpc-test.qday.info
```

Then put the deployed address + block in `web/config.js` (`CONTRACTS[44005]`).

### 4. Scripts (Node + ethers)

```bash
cd scripts && npm install
node e2e.mjs --rpc https://rpc-test.qday.info --contract 0x...   # real testnet (needs funded keys)
node e2e.mjs --rpc http://127.0.0.1:8555 --contract 0x... --fork  # local anvil fork
node relay-gasless.mjs --rpc https://rpc-test.qday.info --contract 0x... \
  --invoice 0x... --payer 0x... --sig 0x... --valid-after 0 --valid-before 1234567890
```

## Project layout

```
src/AevumPay.sol        the payment contract (no dependencies)
test/AevumPay.t.sol     19 unit tests (mock tUSD8 with EIP-3009)
test/AevumPayFork.t.sol 3 fork tests vs the real tUSD8 on Aevum
test/MockUSD8.sol       USDC-style mock token (ERC-20 + EIP-3009)
script/Deploy.s.sol     forge deploy script (legacy tx, Shanghai EVM)
scripts/                deploy.mjs · e2e.mjs · relay-gasless.mjs (ethers v6)
docs/                   static single-page app (ethers v6 via esm.sh, no build step; served by GitHub Pages)
```

## Aevum specifics handled

- **Shanghai EVM** (`evm_version = "shanghai"`): no Cancun opcodes.
- **Legacy transactions** (type 0) — the kit's scripts and relayer do the same.
- **1,000-block log limit**: history reads in 1,000-block chunks.
- **No WebSocket RPC**: polling over HTTPS only.
- **No explorer verification yet**: addresses + exact commit are shared instead.

## Tech

Solidity 0.8.24 · Foundry 1.10.1 · ethers v6 · plain HTML/JS (no framework, no build step).

## Credits

Fresh code written for this challenge (build window 16 Nov – 11 Dec 2026).
Design follows the patterns documented in the official Aevum starter-kit docs
(EIP-3009 nonce binding, chunked log reads, legacy txs) — no starter-kit code was
copied. `lib/forge-std` is vendored under its MIT license (see `lib/forge-std/LICENSE`).

## License

MIT — see `LICENSE`.
