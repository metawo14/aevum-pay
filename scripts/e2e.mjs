// End-to-end test of a deployed AevumPay contract.
// Works against a local anvil fork (impersonates a real tUSD8 holder to fund
// the buyer) or against Aevum Testnet itself (buyer/merchant must already hold
// tQDAY + tUSD8 — run with real keys only there).
//
//   node scripts/e2e.mjs --rpc http://127.0.0.1:8555 --contract 0x... --fork
//   node scripts/e2e.mjs --rpc https://rpc-test.qday.info --contract 0x... \
//        --buyer-key 0x... --merchant-key 0x...
// Prints a JSON summary with every tx hash. Exits non-zero on any failure.
import { ethers } from "ethers";
import { readFileSync } from "fs";

const args = {};
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    if (eq > 2) args[a.slice(2, eq)] = a.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) args[a.slice(2)] = argv[++i];
    else args[a.slice(2)] = true;
  }
}

const rpc = args.rpc || "http://127.0.0.1:8555";
const contractAddr = args.contract;
if (!contractAddr) {
  console.error("Pass --contract 0x... (deploy first with scripts/deploy.mjs)");
  process.exit(1);
}
const isFork = !!args.fork;

const artifact = JSON.parse(readFileSync(new URL("../out/AevumPay.sol/AevumPay.json", import.meta.url)));
const erc20Abi = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function transfer(address,uint256) returns (bool)",
  "function allowance(address,address) view returns (uint256)",
  "function name() view returns (string)",
  "function decimals() view returns (uint8)",
];
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";
// Real tUSD8 holder on Aevum (impersonated on the fork only, to fund the buyer).
const FUNDER = "0x693E322361bdBC101F4028596e89aAcE407Bb09f";

const provider = new ethers.JsonRpcProvider(rpc);
const network = await provider.getNetwork();
const buyer = args["buyer-key"] ? new ethers.Wallet(args["buyer-key"], provider) : ethers.Wallet.createRandom().connect(provider);
const merchant = args["merchant-key"]
  ? new ethers.Wallet(args["merchant-key"], provider)
  : ethers.Wallet.createRandom().connect(provider);
const relayer = ethers.Wallet.createRandom().connect(provider);

const pay = new ethers.Contract(contractAddr, artifact.abi, provider);
const tusd8 = new ethers.Contract(TUSD8, erc20Abi, provider);
const results = { chainId: network.chainId.toString(), contract: contractAddr, txs: {} };
const ok = (name, cond, extra = {}) => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}`, JSON.stringify(extra));
  if (!cond) results.failed = name;
};

async function anvilRpc(method, params) {
  return provider.send(method, params);
}

if (isFork) {
  // Fund everyone with gas + buyer with 100 tUSD8 from a real holder.
  for (const w of [buyer, merchant, relayer]) {
    await anvilRpc("anvil_setBalance", [w.address, "0x8AC7230489E80000"]); // 10 tQDAY
  }
  await anvilRpc("anvil_impersonateAccount", [FUNDER]);
  const funder = await provider.getSigner(FUNDER);
  const tx = await tusd8.connect(funder).transfer(buyer.address, 100_000_000n);
  await tx.wait();
  await anvilRpc("anvil_stopImpersonatingAccount", [FUNDER]);
} else {
  const bal = await tusd8.balanceOf(buyer.address);
  if (bal < 10_000_000n) throw new Error(`buyer holds only ${bal} tUSD8 (need >= 10)`);
  const gas = await provider.getBalance(buyer.address);
  if (gas === 0n) throw new Error("buyer holds no tQDAY for gas");
}

const fmt = (v) => (Number(v) / 1e6).toFixed(6);
const buyerBal0 = await tusd8.balanceOf(buyer.address);
const merchBal0 = await tusd8.balanceOf(merchant.address);
console.log(`buyer ${buyer.address} tUSD8=${fmt(buyerBal0)} merchant ${merchant.address} tUSD8=${fmt(merchBal0)}`);

// 1. Merchant creates an invoice for 10 tUSD8.
const invoiceId = ethers.keccak256(ethers.toUtf8Bytes(`aevumpay-e2e-${Date.now()}`));
const amount = 10_000_000n;
let tx = await pay.connect(merchant).createInvoice(invoiceId, amount, 0, "E2E test invoice — web design");
let rc = await tx.wait();
results.txs.createInvoice = tx.hash;
const inv = await pay.invoiceOf(invoiceId);
ok("createInvoice", inv.merchant === merchant.address && inv.amount === amount && !inv.paid, { invoiceId });

// 2. Buyer approves + pays (standard flow).
tx = await tusd8.connect(buyer).approve(contractAddr, amount);
await tx.wait();
results.txs.approve = tx.hash;
tx = await pay.connect(buyer).payInvoice(invoiceId);
rc = await tx.wait();
results.txs.payInvoice = tx.hash;
const [paid, paidAmount] = await pay.paymentOf(invoiceId);
ok("payInvoice", paid && paidAmount === amount, { tx: tx.hash });
ok(
  "balances after pay",
  (await tusd8.balanceOf(merchant.address)) - merchBal0 === amount &&
    buyerBal0 - (await tusd8.balanceOf(buyer.address)) === amount,
  { merchant: fmt(await tusd8.balanceOf(merchant.address)), buyer: fmt(await tusd8.balanceOf(buyer.address)) }
);

// 3. Payee directory: merchant registers a name, anyone can look it up.
tx = await pay.connect(merchant).registerPayee("aevumpay-demo");
await tx.wait();
results.txs.registerPayee = tx.hash;
ok("payeeOf", (await pay.payeeOf("aevumpay-demo")) === merchant.address);

// 4. Gasless flow: second invoice, buyer signs EIP-3009, relayer submits.
const invoiceId2 = ethers.keccak256(ethers.toUtf8Bytes(`aevumpay-e2e-gasless-${Date.now()}`));
tx = await pay.connect(merchant).createInvoice(invoiceId2, amount, 0, "E2E gasless invoice");
await tx.wait();
results.txs.createInvoice2 = tx.hash;
const domain = {
  name: "tUSD8",
  version: "2",
  chainId: network.chainId,
  verifyingContract: TUSD8,
};
const types = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
};
const validAfter = 0;
const validBefore = Math.floor(Date.now() / 1000) + 3600;
const sig = await buyer.signTypedData(domain, types, {
  from: buyer.address,
  to: contractAddr,
  value: amount,
  validAfter,
  validBefore,
  nonce: invoiceId2,
});
const { v, r, s } = ethers.Signature.from(sig);
tx = await pay.connect(relayer).payInvoiceGasless(invoiceId2, buyer.address, validAfter, validBefore, invoiceId2, v, r, s);
rc = await tx.wait();
results.txs.payInvoiceGasless = tx.hash;
const [paid2] = await pay.paymentOf(invoiceId2);
ok("payInvoiceGasless", paid2, { tx: tx.hash, relayer: relayer.address });

// 5. Cancel flow: third invoice, merchant cancels, pay must revert.
const invoiceId3 = ethers.keccak256(ethers.toUtf8Bytes(`aevumpay-e2e-cancel-${Date.now()}`));
tx = await pay.connect(merchant).createInvoice(invoiceId3, amount, 0, "E2E cancel invoice");
await tx.wait();
tx = await pay.connect(merchant).cancelInvoice(invoiceId3);
await tx.wait();
results.txs.cancelInvoice = tx.hash;
let reverted = false;
try {
  await pay.connect(buyer).payInvoice.staticCall(invoiceId3);
} catch {
  reverted = true;
}
ok("cancelled invoice cannot be paid", reverted);

// 6. History: read InvoicePaid events in 1,000-block chunks from deploy block.
const deployBlock = rc.blockNumber - 50 > 0 ? rc.blockNumber - 50 : 0;
const fromBlock = Math.max(0, deployBlock);
const filter = pay.filters.InvoicePaid;
let events = [];
let from = fromBlock;
const latest = await provider.getBlockNumber();
while (from <= latest) {
  const to = Math.min(from + 999, latest);
  events = events.concat(await pay.queryFilter(filter, from, to));
  from = to + 1;
}
ok("history events found", events.length >= 2, { count: events.length });
results.events = events.map((e) => ({ invoiceId: e.args.invoiceId, payer: e.args.payer, amount: e.args.amount.toString(), tx: e.transactionHash }));

console.log(JSON.stringify(results, null, 2));
if (results.failed) {
  console.error("E2E FAILED at:", results.failed);
  process.exit(1);
}
console.log("E2E ALL GREEN");
