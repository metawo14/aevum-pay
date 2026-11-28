// Deploy AevumPay to Aevum Testnet (or a local fork) with ethers.
// Usage:
//   AEVUM_DEPLOYER_KEY=0x... node scripts/deploy.mjs --rpc https://rpc-test.qday.info
//   node scripts/deploy.mjs --rpc http://127.0.0.1:8555 --key 0x...
// Prints the contract address, deploy tx hash and gas used as JSON.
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

const rpc = args.rpc || process.env.AEVUM_RPC || "https://rpc-test.qday.info";
const key = args.key || process.env.AEVUM_DEPLOYER_KEY;
if (!key) {
  console.error("Missing deployer key: pass --key 0x... or set AEVUM_DEPLOYER_KEY");
  process.exit(1);
}

const artifact = JSON.parse(readFileSync(new URL("../out/AevumPay.sol/AevumPay.json", import.meta.url)));
const provider = new ethers.JsonRpcProvider(rpc);
const wallet = new ethers.Wallet(key, provider);
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483";

const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
const contract = await factory.deploy(TUSD8, { type: 0 }); // legacy tx (Aevum)
const receipt = await contract.deploymentTransaction().wait();
console.log(
  JSON.stringify(
    {
      contract: await contract.getAddress(),
      deployTx: receipt.hash,
      deployer: wallet.address,
      chainId: (await provider.getNetwork()).chainId.toString(),
      gasUsed: receipt.gasUsed.toString(),
      blockNumber: receipt.blockNumber,
      token: TUSD8,
    },
    null,
    2
  )
);
