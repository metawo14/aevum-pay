// AevumPay web app — static, no build step. Ethers v6 via esm.sh.
// Connects MetaMask, switches to Aevum Testnet (44005) or the local fork (440050).
import { ethers } from "https://esm.sh/ethers@6.13.4";
import { CONFIG } from "./config.js";

const TUSD8_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function allowance(address,address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function name() view returns (string)",
];
const AEVUM_CHAIN = {
  chainId: "0xabe5", // 44005
  chainName: "QDay Aevum Testnet",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: ["https://rpc-test.qday.info"],
  blockExplorerUrls: ["https://explorer-test.qday.info"],
};
const FORK_CHAIN = {
  chainId: "0x6b6f2", // 440050
  chainName: "Aevum fork (local)",
  nativeCurrency: { name: "tQDAY", symbol: "tQDAY", decimals: 18 },
  rpcUrls: ["http://127.0.0.1:8555"],
  blockExplorerUrls: ["https://explorer-test.qday.info"],
};

let provider, signer, account, chainId, pay, tusd8, contractAddr, deployBlock;
let loadedInvoice = null;

const $ = (id) => document.getElementById(id);
const logEl = $("log");
function log(msg) {
  logEl.textContent += `\n${new Date().toLocaleTimeString()} ${msg}`;
  logEl.scrollTop = logEl.scrollHeight;
}
const fmt6 = (v) => (Number(v) / 1e6).toFixed(6);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function refreshStatus() {
  if (!provider || !account) return;
  chainId = Number((await provider.getNetwork()).chainId);
  const conf = CONFIG.CONTRACTS[chainId];
  if (!conf || !conf.address) {
    $("netName").textContent = `chain ${chainId} — no AevumPay deployment configured`;
    $("contractAddr").textContent = "—";
    return;
  }
  contractAddr = conf.address;
  deployBlock = conf.deployBlock;
  const artifact = await fetch("./AevumPay.abi.json").then((r) => r.json()).catch(() => null);
  const abi = artifact ? artifact.abi : [];
  pay = new ethers.Contract(contractAddr, abi, signer);
  tusd8 = new ethers.Contract(CONFIG.TUSD8, TUSD8_ABI, signer);
  $("netName").textContent = chainId === 44005 ? "Aevum Testnet (44005)" : `Aevum fork (440050)`;
  $("gasBal").textContent = `${Number(ethers.formatEther(await provider.getBalance(account))).toFixed(4)} tQDAY`;
  $("tokenBal").textContent = `${fmt6(await tusd8.balanceOf(account))} tUSD8`;
  $("contractAddr").textContent = contractAddr;
  $("footContract").textContent = contractAddr;
  $("contractLink").innerHTML = ` <a target="_blank" rel="noopener" href="${CONFIG.EXPLORER}/address/${contractAddr}">explorer ↗</a>`;
  await refreshHistory();
}

async function connect() {
  if (!window.ethereum) {
    alert("No wallet found. Install MetaMask and try again.");
    return;
  }
  provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  signer = await provider.getSigner();
  account = await signer.getAddress();
  chainId = Number((await provider.getNetwork()).chainId);
  if (chainId !== 44005 && chainId !== 440050) {
    try {
      await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xabe5" }] });
    } catch (e) {
      if (e.code === 4902) {
        await window.ethereum.request({ method: "wallet_addEthereumChain", params: [AEVUM_CHAIN] });
      } else throw e;
    }
    chainId = Number((await provider.getNetwork()).chainId);
  }
  $("accountLine").textContent = `Connected: ${short(account)}`;
  $("connectBtn").textContent = "Connected ✓";
  log(`Connected ${account} on chain ${chainId}`);
  await refreshStatus();
  window.ethereum.on("accountsChanged", () => location.reload());
  window.ethereum.on("chainChanged", () => location.reload());
}

async function needWallet() {
  if (!signer) {
    alert("Connect your wallet first.");
    return false;
  }
  return true;
}

$("connectBtn").addEventListener("click", () => connect().catch((e) => log(`connect failed: ${e.message || e}`)));

$("createBtn").addEventListener("click", async () => {
  if (!(await needWallet())) return;
  try {
    const desc = $("invDesc").value.trim();
    const amount = $("invAmount").value.trim();
    const dueDays = parseFloat($("invDue").value.trim() || "0");
    if (!desc || !amount || Number(amount) <= 0) return alert("Fill in a description and an amount > 0.");
    const amountRaw = ethers.parseUnits(amount, 6);
    const dueAt = dueDays > 0 ? Math.floor(Date.now() / 1000) + Math.floor(dueDays * 86400) : 0;
    const invoiceId = ethers.keccak256(ethers.toUtf8Bytes(`${account}-${Date.now()}-${Math.random()}`));
    log(`Creating invoice ${invoiceId} for ${amount} tUSD8…`);
    const tx = await pay.createInvoice(invoiceId, amountRaw, dueAt, desc, { type: 0 });
    await tx.wait();
    log(`Invoice created: ${invoiceId} (tx ${tx.hash})`);
    $("createOut").innerHTML = `Invoice id: <span class="mono">${invoiceId}</span><br>
      Share link: <span class="mono">${location.origin}${location.pathname}#pay=${invoiceId}</span><br>
      Tx: <a target="_blank" rel="noopener" href="${CONFIG.EXPLORER}/tx/${tx.hash}">${short(tx.hash)} ↗</a>`;
    $("payId").value = invoiceId;
    await loadInvoice();
  } catch (e) {
    log(`create failed: ${e.reason || e.message || e}`);
  }
});

async function loadInvoice() {
  if (!(await needWallet())) return;
  const id = $("payId").value.trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(id)) return alert("Paste a valid invoice id (0x + 64 hex chars).");
  try {
    const inv = await pay.invoiceOf(id);
    if (inv.merchant === ethers.ZeroAddress) {
      $("invoiceBox").innerHTML = `<span class="bad">Invoice not found.</span>`;
      loadedInvoice = null;
      return;
    }
    loadedInvoice = { id, ...inv };
    const status = inv.paid
      ? `<span class="pill paid">PAID</span>`
      : inv.cancelled
        ? `<span class="pill cancelled">CANCELLED</span>`
        : `<span class="pill unpaid">UNPAID</span>`;
    const payee = inv.merchant;
    $("invoiceBox").innerHTML = `
      <div>Merchant: <span class="mono">${payee}</span> ${status}</div>
      <div>Amount: <b>${fmt6(inv.amount)} tUSD8</b></div>
      <div>Description: ${esc(inv.description)}</div>
      <div>Due: ${inv.dueAt === 0n ? "no expiry" : new Date(Number(inv.dueAt) * 1000).toLocaleString()}</div>`;
    $("payBtn").disabled = inv.paid || inv.cancelled;
    $("gaslessBtn").disabled = inv.paid || inv.cancelled;
    log(`Loaded invoice ${id}`);
  } catch (e) {
    log(`load failed: ${e.reason || e.message || e}`);
  }
}
$("loadBtn").addEventListener("click", loadInvoice);

$("payBtn").addEventListener("click", async () => {
  if (!loadedInvoice) return;
  try {
    const inv = loadedInvoice;
    const allowed = await tusd8.allowance(account, contractAddr);
    if (allowed < inv.amount) {
      log(`Approving ${fmt6(inv.amount)} tUSD8…`);
      const atx = await tusd8.approve(contractAddr, inv.amount, { type: 0 });
      await atx.wait();
    }
    log(`Paying invoice ${inv.id}…`);
    const tx = await pay.payInvoice(inv.id, { type: 0 });
    const rc = await tx.wait();
    log(`Paid ✓ tx ${tx.hash} (block ${rc.blockNumber})`);
    $("payOut").innerHTML = `Paid ✓ — <a target="_blank" rel="noopener" href="${CONFIG.EXPLORER}/tx/${tx.hash}">${short(tx.hash)} ↗</a>`;
    await loadInvoice();
    await refreshStatus();
  } catch (e) {
    log(`pay failed: ${e.reason || e.message || e}`);
  }
});

$("gaslessBtn").addEventListener("click", async () => {
  if (!loadedInvoice) return;
  try {
    const inv = loadedInvoice;
    const validAfter = 0;
    const validBefore = Math.floor(Date.now() / 1000) + 3600;
    const domain = { name: "tUSD8", version: "2", chainId, verifyingContract: CONFIG.TUSD8 };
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
    log("Signing EIP-3009 authorization (no gas, off-chain)…");
    const sig = await signer.signTypedData(domain, types, {
      from: account,
      to: contractAddr,
      value: inv.amount,
      validAfter,
      validBefore,
      nonce: inv.id,
    });
    const { v, r, s } = ethers.Signature.from(sig);
    log("Submitting as relayer…");
    const tx = await pay.payInvoiceGasless(inv.id, account, validAfter, validBefore, inv.id, v, r, s, { type: 0 });
    const rc = await tx.wait();
    log(`Paid gasless ✓ tx ${tx.hash} (block ${rc.blockNumber})`);
    $("payOut").innerHTML = `Paid gasless ✓ — <a target="_blank" rel="noopener" href="${CONFIG.EXPLORER}/tx/${tx.hash}">${short(tx.hash)} ↗</a>`;
    await loadInvoice();
    await refreshStatus();
  } catch (e) {
    log(`gasless failed: ${e.reason || e.message || e}`);
  }
});

$("regBtn").addEventListener("click", async () => {
  if (!(await needWallet())) return;
  const name = $("regName").value.trim();
  if (!name) return alert("Type a name first.");
  try {
    const tx = await pay.registerPayee(name, { type: 0 });
    await tx.wait();
    log(`Registered payee name "${name}" → ${account}`);
    $("payeeOut").innerHTML = `Registered <b>${esc(name)}</b> → <span class="mono">${account}</span>`;
  } catch (e) {
    log(`register failed: ${e.reason || e.message || e}`);
  }
});

$("lookupBtn").addEventListener("click", async () => {
  if (!(await needWallet())) return;
  const name = $("lookupName").value.trim();
  if (!name) return alert("Type a name first.");
  try {
    const addr = await pay.payeeOf(name);
    $("payeeOut").innerHTML =
      addr === ethers.ZeroAddress
        ? `"${esc(name)}" is <b>not registered</b>.`
        : `"${esc(name)}" → <span class="mono">${addr}</span>`;
    log(`Lookup "${name}" → ${addr}`);
  } catch (e) {
    log(`lookup failed: ${e.reason || e.message || e}`);
  }
});

async function refreshHistory() {
  if (!pay || !account) return;
  try {
    const ids = await pay.merchantInvoices(account);
    const rows = [];
    for (const id of ids) {
      const inv = await pay.invoiceOf(id);
      const status = inv.paid
        ? `<span class="pill paid">PAID</span>`
        : inv.cancelled
          ? `<span class="pill cancelled">CANCELLED</span>`
          : `<span class="pill unpaid">UNPAID</span>`;
      rows.push(`<tr><td class="mono">${short(id)}</td><td class="mono">${short(inv.merchant)}</td>
        <td>${fmt6(inv.amount)}</td><td>${status}</td>
        <td><a href="#pay=${id}" onclick="document.getElementById('payId').value='${id}';document.getElementById('loadBtn').click();return false;">open</a></td></tr>`);
    }
    $("myInvoices").innerHTML = rows.length
      ? rows.join("")
      : `<tr><td colspan="5" class="muted">No invoices yet — create one above.</td></tr>`;
    // Recent payments, chunked (Aevum eth_getLogs limit: 1,000 blocks).
    const latest = await provider.getBlockNumber();
    const from = Math.max(0, (deployBlock || latest) - 0);
    let events = [];
    let f = from;
    while (f <= latest) {
      const to = Math.min(f + 999, latest);
      events = events.concat(await pay.queryFilter(pay.filters.InvoicePaid, f, to));
      f = to + 1;
    }
    events = events.slice(-10).reverse();
    $("recentPayments").innerHTML = events.length
      ? events
          .map(
            (e) => `<tr><td class="mono">${short(e.args.invoiceId)}</td><td class="mono">${short(e.args.payer)}</td>
              <td>${fmt6(e.args.amount)}</td>
              <td><a target="_blank" rel="noopener" href="${CONFIG.EXPLORER}/tx/${e.transactionHash}">${short(e.transactionHash)} ↗</a></td></tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="muted">No payments yet.</td></tr>`;
  } catch (e) {
    log(`history failed: ${e.reason || e.message || e}`);
  }
}
$("refreshBtn").addEventListener("click", refreshHistory);

// Deep link: #pay=<invoiceId>
if (location.hash.startsWith("#pay=")) {
  $("payId").value = location.hash.slice(5);
}

// If a wallet is already connected, pick it up silently.
if (window.ethereum) {
  provider = new ethers.BrowserProvider(window.ethereum);
  provider
    .listAccounts()
    .then(async (accs) => {
      if (accs.length) await connect().catch(() => {});
    })
    .catch(() => {});
}
