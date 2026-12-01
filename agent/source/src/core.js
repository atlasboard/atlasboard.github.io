// ATLAS Agent core: chain reads, plans, bundle simulation. Runs in the browser and in Node.
// The agent never holds a key. It prepares transactions, simulates them on Robinhood Chain mainnet,
// and the person signs each one in their own wallet.
import { keccak_256 } from "@noble/hashes/sha3";

export const CFG = {
  rpc: "https://rpc.mainnet.chain.robinhood.com",
  chainId: 4663,
  explorer: "https://robinhoodchain.blockscout.com",
  kyber: "https://aggregator-api.kyberswap.com/robinhood/api/v1",
  native: "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  atlas: "0x95dd0f4943ab2c9304004f87efcfab325c360da3",
  usdg: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  escrow: "0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e", // Pons creator-fee escrow (Sourcify verified)
  team: "0x5834e044c11aaecca82ebbdfe9e64a45d526ce20",   // ATLAS team wallet, the one the burn rule applies to
  dead: "0x000000000000000000000000000000000000dead",
  roots: "0x8e4fcb517b0ea43bd9265ba149f7a430c4c35d6e",
  atlasFrom: 125606452,
  burnShare: 25, // percent of creator fees that buys and burns ATLAS
};
const hex0 = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
export const keccak = (s) => "0x" + hex0(keccak_256(new TextEncoder().encode(s)));
export const sel = (sig) => keccak(sig).slice(0, 10);
const TOPIC = { transfer: keccak("Transfer(address,address,uint256)"), credited: keccak("Credited(address,address,uint256)"), claimed: keccak("Claimed(address,uint256)") };
export const pad32 = (v) => (typeof v === "bigint" ? v.toString(16) : String(v).replace(/^0x/, "").toLowerCase()).padStart(64, "0");
export const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a || "");
export const lc = (a) => String(a).toLowerCase();

// ---------- rpc ----------
export async function rpc(method, params) {
  for (let attempt = 0; ; attempt++) {
    let j;
    try { j = await (await fetch(CFG.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json(); }
    catch (e) { if (attempt < 4) { await sleep(600 * 2 ** attempt); continue; } throw e; }
    if (j.error && /too many|rate|limit|timeout/i.test(j.error.message || "") && attempt < 5) { await sleep(700 * 2 ** attempt); continue; }
    if (j.error) { const e = new Error(j.error.message || "rpc error"); e.data = j.error.data; throw e; }
    return j.result;
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const head = async () => parseInt(await rpc("eth_blockNumber", []), 16);
async function logs(filter, from, to) {
  const out = [];
  for (let a = from; a <= to; a += 29000) out.push(...(await rpc("eth_getLogs", [{ ...filter, fromBlock: "0x" + a.toString(16), toBlock: "0x" + Math.min(to, a + 28999).toString(16) }])));
  return out;
}

// ---------- tokens ----------
const META = new Map([[CFG.native, { symbol: "ETH", decimals: 18 }]]);
function decodeString(h) {
  const d = h.slice(2);
  if (d.length >= 128) { const len = parseInt(d.slice(64, 128), 16); return new TextDecoder().decode(Uint8Array.from((d.slice(128, 128 + len * 2).match(/.{2}/g) || []).map((x) => parseInt(x, 16)))); }
  return new TextDecoder().decode(Uint8Array.from((d.match(/.{2}/g) || []).map((x) => parseInt(x, 16)))).replace(/\0/g, "");
}
export async function tokenMeta(token) {
  token = lc(token);
  if (META.has(token)) return META.get(token);
  const [s, d] = await Promise.all([rpc("eth_call", [{ to: token, data: sel("symbol()") }, "latest"]), rpc("eth_call", [{ to: token, data: sel("decimals()") }, "latest"])]);
  const m = { symbol: decodeString(s) || "TOKEN", decimals: parseInt(d, 16) };
  META.set(token, m);
  return m;
}
export async function balanceOf(token, who) {
  if (lc(token) === CFG.native) return BigInt(await rpc("eth_getBalance", [who, "latest"]));
  return BigInt(await rpc("eth_call", [{ to: token, data: sel("balanceOf(address)") + pad32(who) }, "latest"]));
}
export const toUnits = (amt, dec) => { const [i, f = ""] = String(amt).trim().split("."); if (!/^\d+$/.test(i || "0") || !/^\d*$/.test(f)) throw new Error(`"${amt}" is not an amount`); return BigInt(i || 0) * 10n ** BigInt(dec) + BigInt((f + "0".repeat(dec)).slice(0, dec) || 0); };
export const fromUnits = (v, dec, dp = 6) => { const n = Number(v) / 10 ** dec; return n.toLocaleString("en-US", { maximumFractionDigits: dp }); };
export async function resolveToken(t) {
  const s = String(t || "").trim();
  if (/^eth$/i.test(s)) return CFG.native;
  if (/^atlas$/i.test(s)) return CFG.atlas;
  if (/^usdg$/i.test(s)) return CFG.usdg;
  if (isAddr(s)) return lc(s);
  throw new Error(`unknown token "${s}": use ETH, ATLAS, USDG or a 0x address`);
}

// ---------- the ATLAS burn rule ----------
const BURN_CACHE = new Map();
/** Fees credited to the wallet since its last ATLAS burn, the share owed to the next burn, and what can be claimed. */
export async function burnStatus(wallet = CFG.team) {
  wallet = lc(wallet);
  const end = await head();
  // burns are scanned once from the token's first block, then only the new blocks on later calls
  const c = BURN_CACHE.get(wallet) || { to: CFG.atlasFrom - 1, burns: [] };
  if (end > c.to) { c.burns.push(...(await logs({ address: CFG.atlas, topics: [TOPIC.transfer, "0x" + pad32(wallet), "0x" + pad32(CFG.dead)] }, c.to + 1, end))); c.to = end; BURN_CACHE.set(wallet, c); }
  const burns = c.burns;
  const last = burns.at(-1) || null;
  const from = last ? parseInt(last.blockNumber, 16) + 1 : CFG.atlasFrom;
  const credits = await logs({ address: CFG.escrow, topics: [TOPIC.credited, "0x" + pad32(wallet)] }, from, end);
  const fees = credits.reduce((s, l) => s + BigInt("0x" + l.data.slice(2, 66)), 0n);
  const claimable = BigInt(await rpc("eth_call", [{ to: CFG.escrow, data: sel("balanceOf(address)") + pad32(wallet) }, "latest"]));
  let lastTime = null;
  if (last) { const b = await rpc("eth_getBlockByNumber", [last.blockNumber, false]); lastTime = parseInt(b.timestamp, 16); }
  return {
    wallet, block: end, burns: burns.length,
    lastBurn: last ? { tx: last.transactionHash, block: parseInt(last.blockNumber, 16), time: lastTime, amount: BigInt(last.data) } : null,
    credits: credits.length, fees, owed: (fees * BigInt(CFG.burnShare)) / 100n, claimable,
  };
}

// ---------- KyberSwap (same router the ATLAS Swap tool uses) ----------
export async function kyberQuote(tokenIn, tokenOut, amountIn) {
  const j = await (await fetch(`${CFG.kyber}/routes?tokenIn=${tokenIn}&tokenOut=${tokenOut}&amountIn=${amountIn}`, { headers: { "x-client-id": "atlas" } })).json();
  if (j.code !== 0 || !j.data) throw new Error("no swap route for this pair and size right now");
  return { routeSummary: j.data.routeSummary, router: lc(j.data.routerAddress), amountOut: BigInt(j.data.routeSummary.amountOut) };
}
export async function kyberBuild(q, sender, slippageBps) {
  const j = await (await fetch(`${CFG.kyber}/route/build`, { method: "POST", headers: { "content-type": "application/json", "x-client-id": "atlas" }, body: JSON.stringify({ routeSummary: q.routeSummary, sender, recipient: sender, slippageTolerance: slippageBps }) })).json();
  if (j.code !== 0 || !j.data) throw new Error(j.message || "could not build the swap");
  return { from: sender, to: lc(j.data.routerAddress), data: j.data.data, value: "0x" + BigInt(j.data.transactionValue || "0").toString(16) };
}

// ---------- plans ----------
// A plan is a list of steps. Each step knows how to build its transaction from the live chain, so a step that
// depends on an earlier one (a burn of "what the swap bought") is built from that step's real result.
export function newPlan(from) { return { from: lc(from), steps: [], notes: [] }; }

export function addClaim(plan) {
  plan.steps.push({ kind: "claim", label: "Claim creator fees from the Pons escrow", build: async () => ({ from: plan.from, to: CFG.escrow, data: sel("claim()"), value: "0x0" }) });
}
export function addSwap(plan, { tokenIn, tokenOut, amount, slippageBps = 100 }) {
  const step = { kind: "swap", tokenIn, tokenOut, amount, slippageBps, label: "", needsApprove: lc(tokenIn) !== CFG.native };
  step.build = async () => { const q = await kyberQuote(tokenIn, tokenOut, amount); step.quote = q; return kyberBuild(q, plan.from, slippageBps); };
  if (step.needsApprove) plan.steps.push({ kind: "approve", label: "", token: tokenIn, amount, build: async () => { const q = await kyberQuote(tokenIn, tokenOut, amount); return { from: plan.from, to: tokenIn, data: sel("approve(address,uint256)") + pad32(q.router) + pad32(amount), value: "0x0" }; } });
  plan.steps.push(step);
  return step;
}
/** amount: a bigint, or { fromStep: index } for "everything that step delivered of this token". */
export function addTransfer(plan, { token, to, amount, burn }) {
  plan.steps.push({ kind: burn ? "burn" : "transfer", token, to: burn ? CFG.dead : lc(to), amount, label: "",
    build: async (ctx) => {
      const amt = typeof amount === "bigint" ? amount : ctx.received(amount.fromStep, token);
      if (!amt || amt <= 0n) throw new Error("nothing to send: the earlier step delivered 0");
      if (lc(token) === CFG.native) return { from: plan.from, to: burn ? CFG.dead : lc(to), data: "0x", value: "0x" + amt.toString(16) };
      return { from: plan.from, to: token, data: sel("transfer(address,uint256)") + pad32(burn ? CFG.dead : to) + pad32(amt), value: "0x0" };
    } });
}
export function addSeal(plan, { text }) {
  plan.steps.push({ kind: "seal", text, label: "Seal a SHA-256 fingerprint of a note (0 ETH, to yourself)",
    build: async () => { const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))); return { from: plan.from, to: plan.from, data: "0x" + hex0(h), value: "0x0" }; } });
}
export async function label(plan) {
  for (const s of plan.steps) {
    if (s.kind === "swap") { const [a, b] = await Promise.all([tokenMeta(s.tokenIn), tokenMeta(s.tokenOut)]); s.label = `Swap ${fromUnits(s.amount, a.decimals)} ${a.symbol} for ${b.symbol} (KyberSwap, ${s.slippageBps / 100}% max slippage)`; }
    if (s.kind === "approve") { const m = await tokenMeta(s.token); s.label = `Approve exactly ${fromUnits(s.amount, m.decimals)} ${m.symbol} for the swap router`; }
    if (s.kind === "transfer" || s.kind === "burn") { const m = await tokenMeta(s.token); const what = typeof s.amount === "bigint" ? `${fromUnits(s.amount, m.decimals)} ${m.symbol}` : `all the ${m.symbol} step ${s.amount.fromStep + 1} delivers`; s.label = s.kind === "burn" ? `Burn ${what} (send to 0x…dEaD)` : `Send ${what} to ${s.to.slice(0, 6)}…${s.to.slice(-4)}`; }
  }
  return plan;
}

// ---------- simulation ----------
export function transfersIn(logs, who) {
  who = lc(who);
  const L = logs || [];
  // in a simulation with traceTransfers, native ETH moves appear as Transfer logs from 0xeeee…; on a real
  // receipt they don't, and the escrow's Claimed event is how a claim shows up
  const traced = L.some((l) => lc(l.address) === CFG.native);
  const out = [];
  for (const l of L) {
    if (l.topics?.[0] === TOPIC.transfer && l.topics.length >= 3) out.push({ token: lc(l.address), from: "0x" + l.topics[1].slice(26), to: "0x" + l.topics[2].slice(26), amount: BigInt(l.data === "0x" ? 0 : l.data) });
    if (!traced && lc(l.address) === CFG.escrow && l.topics?.[0] === TOPIC.claimed) out.push({ token: CFG.native, from: CFG.escrow, to: "0x" + l.topics[1].slice(26), amount: BigInt("0x" + l.data.slice(2, 66)) });
  }
  return out.filter((t) => t.from === who || t.to === who);
}
export function dedupMoves(moves) { const d = []; for (const m of moves) if (!d.some((x) => x.token === m.token && x.from === m.from && x.to === m.to && x.amount === m.amount)) d.push(m); return d; }
/**
 * Build every step against simulated state and run them as one bundle with eth_simulateV1, so step 3 sees
 * what steps 1 and 2 did. Returns per-step results and the net change of each asset for the wallet.
 */
export async function simulate(plan) {
  const txs = [], results = [];
  const ctx = { received: (i, token) => (results[i]?.moves || []).filter((m) => m.to === plan.from && lc(m.token) === lc(token)).reduce((s, m) => s + m.amount, 0n) };
  for (let i = 0; i < plan.steps.length; i++) {
    const s = plan.steps[i];
    let tx;
    try { tx = await s.build(ctx); } catch (e) { results.push({ ok: false, error: e.message }); break; }
    txs.push(tx);
    const r = await rpc("eth_simulateV1", [{ blockStateCalls: [{ calls: txs.map((t) => ({ from: t.from, to: t.to, data: t.data, value: t.value || "0x0" })) }], validation: false, traceTransfers: true }, "latest"]);
    const call = r[0].calls[i];
    const ok = call.status === "0x1";
    const moves = transfersIn(call.logs, plan.from);
    if (lc(tx.value || "0x0") !== "0x0") moves.push({ token: CFG.native, from: plan.from, to: lc(tx.to), amount: BigInt(tx.value) });
    // traceTransfers reports native ETH moves as logs from 0xeeee…; keep ours, avoid double counting
    const dedup = []; for (const m of moves) if (!dedup.some((d) => d.token === m.token && d.from === m.from && d.to === m.to && d.amount === m.amount)) dedup.push(m);
    results.push({ ok, gas: parseInt(call.gasUsed, 16), moves: dedup, error: ok ? null : (call.error?.message || "reverted"), tx });
    if (!ok) break;
  }
  const net = new Map();
  for (const r of results) for (const m of r.moves || []) { const k = lc(m.token); const v = (net.get(k) || 0n) + (m.to === plan.from ? m.amount : -m.amount); net.set(k, v); }
  return { ok: results.length === plan.steps.length && results.every((r) => r.ok), results, net, txs };
}

// ---------- recipes ----------
/** The hourly ATLAS burn as one plan: claim, buy ATLAS with exactly the owed share, burn what was bought. */
export async function burnPlan(wallet = CFG.team, { slippageBps = 300, status } = {}) {
  const st = status || (await burnStatus(wallet));
  const plan = newPlan(wallet);
  plan.status = st;
  if (st.owed <= 0n) { plan.notes.push("No fees since the last burn, so nothing is owed."); return plan; }
  if (st.claimable > 0n) addClaim(plan);
  addSwap(plan, { tokenIn: CFG.native, tokenOut: CFG.atlas, amount: st.owed, slippageBps });
  addTransfer(plan, { token: CFG.atlas, amount: { fromStep: plan.steps.length - 1 }, burn: true });
  return label(plan);
}

// ---------- execution, one step at a time, from the person's wallet ----------
/** Build step i from the real results so far, simulate it alone, then hand it to send(tx) (the wallet). */
export async function executeStep(plan, i, done, send, say = () => {}) {
  const ctx = { received: (k, token) => (done[k]?.moves || []).filter((m) => m.to === plan.from && lc(m.token) === lc(token)).reduce((s, m) => s + m.amount, 0n) };
  const tx = await plan.steps[i].build(ctx);
  say("simulating this step on mainnet…");
  await rpc("eth_call", [{ from: tx.from, to: tx.to, data: tx.data, value: tx.value || "0x0" }, "latest"]).catch((e) => { throw new Error("simulation failed, nothing was sent: " + e.message); });
  try { const [g, gp] = await Promise.all([rpc("eth_estimateGas", [{ from: tx.from, to: tx.to, data: tx.data, value: tx.value || "0x0" }]), rpc("eth_gasPrice", [])]); tx.gas = "0x" + ((BigInt(g) * 13n) / 10n).toString(16); tx.maxFeePerGas = "0x" + (BigInt(gp) * 2n).toString(16); tx.maxPriorityFeePerGas = "0x0"; } catch {}
  say("simulation passed · confirm in your wallet");
  const hash = await send(tx);
  say(`sent ${hash.slice(0, 10)}… · waiting for the block`);
  for (let k = 0; k < 120; k++) {
    const rc = await rpc("eth_getTransactionReceipt", [hash]);
    if (rc) {
      const moves = transfersIn(rc.logs, plan.from);
      if (lc(tx.value || "0x0") !== "0x0") moves.push({ token: CFG.native, from: plan.from, to: lc(tx.to), amount: BigInt(tx.value) });
      return { ok: rc.status === "0x1", hash, block: parseInt(rc.blockNumber, 16), moves: dedupMoves(moves) };
    }
    await sleep(2000);
  }
  throw new Error("still waiting for " + hash);
}
