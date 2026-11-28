// Relay one gasless (EIP-3009) AevumPay payment.
// The buyer signs off-chain (see web app "Sign gasless" or the e2e script);
// this script submits payInvoiceGasless and pays the gas.
//   RELAYER_KEY=0x... node scripts/relay-gasless.mjs --rpc https://rpc-test.qday.info \
//     --contract 0x... --invoice 0x... --payer 0x... --sig 0x... \
//     --valid-after 0 --valid-before 1234567890
// The signature must be over ReceiveWithAuthorization with to=<contract>,
// value=<invoice amount>, nonce=<invoiceId>.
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

const rpc = args.rpc || "https://rpc-test.qday.info";
const key = args.key || process.env.RELAYER_KEY;
if (!key) {
  console.error("Missing relayer key: pass --key 0x... or set RELAYER_KEY");
  process.exit(1);
}
for (const f of ["contract", "invoice", "payer", "sig", "valid-after", "valid-before"]) {
  if (!args[f]) {
    console.error(`Missing --${f}`);
    process.exit(1);
  }
}

const artifact = JSON.parse(readFileSync(new URL("../out/AevumPay.sol/AevumPay.json", import.meta.url)));
const provider = new ethers.JsonRpcProvider(rpc);
const relayer = new ethers.Wallet(key, provider);
const pay = new ethers.Contract(args.contract, artifact.abi, relayer);
const { v, r, s } = ethers.Signature.from(args.sig);
const tx = await pay.payInvoiceGasless(
  args.invoice,
  args.payer,
  BigInt(args["valid-after"]),
  BigInt(args["valid-before"]),
  args.invoice, // nonce == invoiceId
  v,
  r,
  s,
  { type: 0 }
);
console.log(JSON.stringify({ tx: tx.hash, relayer: relayer.address }, null, 2));
const rc = await tx.wait();
console.log(`confirmed in block ${rc.blockNumber}, status ${rc.status}`);
