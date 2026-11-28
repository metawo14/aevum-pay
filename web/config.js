// AevumPay deployment config. Update after the real testnet deploy:
// CONTRACTS[44005] = the Aevum Testnet address, DEPLOY_BLOCK_44005 = its block.
export const CONFIG = {
  TUSD8: "0x456569838f1d43009A91ebA4263147Afd7233483",
  CHAIN_ID: 44005,
  FORK_CHAIN_ID: 440050,
  RPC: "https://rpc-test.qday.info",
  EXPLORER: "https://explorer-test.qday.info",
  CONTRACTS: {
    // Local anvil fork deployment (verified end-to-end 29 Nov 2026).
    440050: {
      address: "0xDdA52c4971FF553fD5cA815b5A16123da62F5545",
      deployBlock: 4368203,
      deployTx: "0x0b0eced24c5ebbe337bbc3c491f62af83bff63ae31588a3185de64527641161e",
    },
    // Aevum Testnet — set after funding + deploy (see README).
    44005: { address: "", deployBlock: 0, deployTx: "" },
  },
};
