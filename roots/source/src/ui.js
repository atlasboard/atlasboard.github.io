// Shared wallet helpers for the Roots pages.
import * as R from "./core.js";
export * from "./core.js";
const eth = () => window.ethereum;
const rq = (method, params = []) => eth().request({ method, params });
let account = null, keys = null;
export async function connect() {
  if (!eth()) throw new Error("No wallet found in this browser. Open this page in a browser with a wallet extension.");
  [account] = await rq("eth_requestAccounts");
  if (parseInt(await rq("eth_chainId"), 16) !== R.CFG.chainId) {
    try { await rq("wallet_switchEthereumChain", [{ chainId: "0x1237" }]); }
    catch (e) { if (e.code === 4902 || /unrecognized|not added/i.test(e.message || "")) await rq("wallet_addEthereumChain", [{ chainId: "0x1237", chainName: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [R.CFG.rpc], blockExplorerUrls: ["https://robinhoodchain.blockscout.com"] }]); else throw e; }
  }
  account = account.toLowerCase();
  return account;
}
export const me = () => account;
/** One signature makes all Roots keys. Kept for this tab only (sessionStorage), never sent anywhere. */
export async function unlock() {
  if (!account) await connect();
  if (keys && keys.account === account) return keys;
  let sig = null;
  try { sig = sessionStorage.getItem("atlas.roots.sig." + account); } catch {}
  if (!sig) { sig = await rq("personal_sign", [R.toHex(new TextEncoder().encode(R.SIGN_MESSAGE)), account]); try { sessionStorage.setItem("atlas.roots.sig." + account, sig); } catch {} }
  keys = { account, ...(await R.keysFromSignature(sig)) };
  return keys;
}
/** Simulate, then send one note from the connected wallet; resolves with the receipt. */
export async function sendNote(kind, to, data, say = () => {}) {
  if (!account) await connect();
  // never send unless AtlasRoots is really there: a wrong or empty address would make the note go nowhere
  if (!/^0x[0-9a-fA-F]{40}$/.test(R.CFG.roots) || /^0x0{40}$/.test(R.CFG.roots)) throw new Error("AtlasRoots address is not loaded. Reload the page with Ctrl+Shift+R.");
  const code = await R.rpc("eth_getCode", [R.CFG.roots, "latest"]);
  if (!code || code === "0x" || code.length < 600) throw new Error("No AtlasRoots contract at " + R.CFG.roots + ". Nothing was sent.");
  const tx = R.noteTx(account, kind, to, data);
  say("simulating on Robinhood Chain…");
  await R.rpc("eth_call", [tx, "latest"]).catch((e) => { throw new Error("simulation failed, nothing was sent: " + e.message); });
  // give the wallet the gas and fee so wallets that can't estimate on Robinhood Chain still work
  try { const [g, gp] = await Promise.all([R.rpc("eth_estimateGas", [tx]), R.rpc("eth_gasPrice", [])]); tx.gas = "0x" + (BigInt(g) * 13n / 10n).toString(16); tx.maxFeePerGas = "0x" + (BigInt(gp) * 2n).toString(16); tx.maxPriorityFeePerGas = "0x0"; } catch {}
  say("simulation passed · confirm in your wallet");
  const h = await rq("eth_sendTransaction", [tx]);
  say(`sent ${h.slice(0, 10)}… · waiting for the block`);
  for (let i = 0; i < 90; i++) { const rc = await R.rpc("eth_getTransactionReceipt", [h]); if (rc) { if (rc.status !== "0x1") throw new Error("the transaction reverted"); return { hash: h, block: parseInt(rc.blockNumber, 16) }; } await new Promise((r) => setTimeout(r, 2000)); }
  throw new Error("still waiting for " + h);
}
export const short = (a, n = 6) => a ? a.slice(0, n) + "…" + a.slice(-4) : "";
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const EXP = "https://robinhoodchain.blockscout.com";
