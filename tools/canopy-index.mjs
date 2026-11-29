// Builds canopy-index.json for atlasboard.dev/canopy.
// Reads Robinhood Chain directly, no API keys, no dependencies (Node 20+):
//   1. every Pons curve buy and sell in the last 24 hours
//   2. the live state of each curve that traded (reserves, progress to graduation)
//   3. name, symbol and supply of each token, and the ETH price from the WETH/USDG pool
//   4. the launch block and dev wallet of each token (kept from the previous run when known)
// Keeps the 150 biggest ETH- or USDG-paired tokens with at least 3 trades. ATLAS is always kept.
// Usage: node tools/canopy-index.mjs [out=canopy-index.json]
import fs from "node:fs";

const RPC = process.env.RPC_URL || "https://rpc.mainnet.chain.robinhood.com";
const OUT = process.argv[2] || "canopy-index.json";
const T_BUY = "0xec36bf571f136799e8dc0b0b8bea4b04d8bd3d43de838aab0d5fc21d4cbfc455";
const T_SELL = "0x8113d738abdcb6b38357e9d53a54a7157861a09031b453651f0fe7fe151f59df";
const T_LAUNCH = "0xdcacba5e347ae7abd91cb519eb877af8fa7774e347b85dd3ddcd24a2ba8cdf37";
const LAUNCHPAD = "0xe33e9e479df8802cb0866d5d05258bec4cf62948";
const MC3 = "0xca11bde05977b3631167028862be2a173976ca11";
const POOL = "0x52e65b17fb6e5ba00ed806f37afcd2daa50271ca"; // WETH/USDG, token0 WETH (18), token1 USDG (6)
const USDG = "0x5fc5360d0400a0fd4f2af552add042d716f1d168";
const ZERO = "0x0000000000000000000000000000000000000000";
const ALWAYS = ["0x95dd0f4943ab2c9304004f87efcfab325c360da3"]; // ATLAS
const KEEP = 150, MIN_TRADES = 3, CHUNK = 29000;
const SEL = { token: "fc0c546a", pairToken: "3de35b79", quoteReserve: "9da771f4", tokenReserve: "cbcb3171", realQuoteReserve: "4f1f58fd",
  graduationThreshold: "8b0bc501", graduated: "e7c2b772", launchedAt: "bf56b371", name: "06fdde03", symbol: "95d89b41", totalSupply: "18160ddd", slot0: "3850c7bd" };

let id = 0;
async function rpc(method, params) {
  for (let k = 0; ; k++) {
    try {
      const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } catch (e) {
      if (k >= 8) throw e;
      await new Promise((z) => setTimeout(z, 900 * (k + 1)));
    }
  }
}
const hex = (n) => "0x" + n.toString(16);
const pad = (s) => s.replace(/^0x/, "").padStart(64, "0");
const word = (h, i = 0) => h.slice(2 + i * 64, 2 + (i + 1) * 64);
const u = (h, i = 0) => (h && h.length >= 66 ? BigInt("0x" + word(h, i)) : 0n);
const addr = (h) => (h && h.length >= 66 ? "0x" + word(h).slice(24) : null);
const str = (h) => {
  try { const len = parseInt(h.slice(66, 130), 16); return Buffer.from(h.slice(130, 130 + len * 2), "hex").toString("utf8").replace(/[^\x20-\x7e]/g, "").trim(); }
  catch { return ""; }
};

/** Multicall3.aggregate3 with allowFailure = true. Every call is [target, 4-byte selector + args]. */
async function multicall(calls) {
  const out = [];
  for (let s = 0; s < calls.length; s += 400) {
    const part = calls.slice(s, s + 400);
    const tuples = part.map(([to, data]) => { const d = data.replace(/^0x/, ""), len = d.length / 2; return pad(to) + pad("1") + pad(hex(96)) + pad(hex(len)) + d.padEnd(Math.ceil(len / 32) * 64, "0"); });
    let offs = "", cur = part.length * 32;
    for (const t of tuples) { offs += pad(hex(cur)); cur += t.length / 2; }
    const res = (await rpc("eth_call", [{ to: MC3, data: "0x82ad56cb" + pad(hex(32)) + pad(hex(part.length)) + offs + tuples.join("") }, "latest"])).slice(2);
    const n = parseInt(res.slice(64, 128), 16);
    for (let i = 0; i < n; i++) {
      const o = parseInt(res.slice(128 + i * 64, 192 + i * 64), 16) * 2 + 128;
      const ok = parseInt(res.slice(o, o + 64), 16) === 1;
      const bo = parseInt(res.slice(o + 64, o + 128), 16) * 2 + o, bl = parseInt(res.slice(bo, bo + 64), 16);
      out.push(ok ? "0x" + res.slice(bo + 64, bo + 64 + bl * 2) : null);
    }
  }
  return out;
}
async function pool(items, n, fn) { let i = 0; const res = []; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; res[k] = await fn(items[k]); } })); return res; }

const prev = (() => { try { return JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { return { tokens: [] }; } })();
const known = new Map(prev.tokens.filter((t) => t.lb).map((t) => [t.c, { dev: t.dev, lb: t.lb }]));

const head = parseInt(await rpc("eth_blockNumber", []), 16);
const [bHead, bOld] = await Promise.all([rpc("eth_getBlockByNumber", [hex(head), false]), rpc("eth_getBlockByNumber", [hex(head - 1_000_000), false])]);
const headTs = parseInt(bHead.timestamp, 16), blockTime = (headTs - parseInt(bOld.timestamp, 16)) / 1_000_000;
console.log(`head ${head}, ${blockTime.toFixed(4)} s per block`);

// 1. trades in the last 24 hours
const span = Math.ceil(86400 / blockTime), ranges = [];
for (let to = head; to > head - span; to -= CHUNK) ranges.push([Math.max(head - span, to - CHUNK + 1), to]);
const logs = (await pool(ranges, 3, ([a, b]) => rpc("eth_getLogs", [{ fromBlock: hex(a), toBlock: hex(b), topics: [[T_BUY, T_SELL]] }]))).flat();
const agg = new Map();
for (const l of logs) {
  const c = l.address.toLowerCase(), g = agg.get(c) || { tr: 0, b: 0, sl: 0 };
  g.tr++; if (l.topics[0] === T_BUY) g.b++; else g.sl++;
  agg.set(c, g);
}
console.log(`${logs.length} trades on ${agg.size} curves`);

// 2. curve state
const curves = [...agg.keys()];
const F = ["token", "pairToken", "quoteReserve", "tokenReserve", "realQuoteReserve", "graduationThreshold", "graduated", "launchedAt"];
const st = await multicall(curves.flatMap((c) => F.map((f) => [c, SEL[f]])));
const rows = [];
curves.forEach((c, i) => {
  const r = Object.fromEntries(F.map((f, k) => [f, st[i * F.length + k]]));
  if (!r.token || !r.tokenReserve || !r.quoteReserve) return;
  const pair = (addr(r.pairToken) || ZERO).toLowerCase();
  if (pair !== ZERO && pair !== USDG) return; // other pairs have no honest USD price here
  rows.push({ c, t: addr(r.token).toLowerCase(), q: pair === USDG ? "USDG" : "ETH", qr: u(r.quoteReserve), trs: u(r.tokenReserve),
    p: u(r.graduationThreshold) ? Number(u(r.realQuoteReserve)) / Number(u(r.graduationThreshold)) : 0, gr: u(r.graduated) === 1n, la: Number(u(r.launchedAt)), ...agg.get(c) });
});

// 3. ETH price, token metadata, market cap
const s0 = await rpc("eth_call", [{ to: POOL, data: "0x" + SEL.slot0 }, "latest"]);
const sq = Number(u(s0)) / 2 ** 96, ETH = sq * sq * 1e12;
const md = await multicall(rows.flatMap((r) => [[r.t, SEL.name], [r.t, SEL.symbol], [r.t, SEL.totalSupply]]));
rows.forEach((r, i) => {
  r.n = str(md[i * 3]).slice(0, 32) || "?"; r.s = str(md[i * 3 + 1]).slice(0, 12) || "?";
  const sup = Number(u(md[i * 3 + 2])) / 1e18, tr = Number(r.trs) / 1e18;
  const price = r.q === "USDG" ? Number(r.qr) / 1e6 / tr : (Number(r.qr) / 1e18 / tr) * ETH;
  r.mc = Number.isFinite(price * sup) ? Math.round(price * sup) : 0;
});
const eligible = rows.filter((r) => r.tr >= MIN_TRADES && r.mc > 0).sort((a, b) => b.mc - a.mc);
const pick = eligible.slice(0, KEEP);
for (const a of ALWAYS) if (!pick.some((r) => r.t === a)) { const r = rows.find((x) => x.t === a); if (r) pick.push(r); }

/** Block whose timestamp is about `ts`, by interpolation search (block times on this chain drift). */
const tsCache = new Map([[head, headTs]]);
async function tsOf(n) { if (!tsCache.has(n)) tsCache.set(n, parseInt((await rpc("eth_getBlockByNumber", [hex(n), false])).timestamp, 16)); return tsCache.get(n); }
async function blockAt(ts) {
  let lo = 1, hi = head, tlo = await tsOf(lo), thi = headTs;
  for (let i = 0; i < 24 && hi - lo > 2000; i++) {
    let g = Math.round(lo + ((ts - tlo) / Math.max(1, thi - tlo)) * (hi - lo));
    g = Math.min(hi - 1, Math.max(lo + 1, g)); const tg = await tsOf(g);
    if (tg < ts) { lo = g; tlo = tg; } else { hi = g; thi = tg; }
    if (Math.abs(tg - ts) <= 30) return g;
  }
  return Math.round((lo + hi) / 2);
}

// 4. launch block and dev wallet (Launched event on the launchpad, found near launchedAt)
await pool(pick, 3, async (r) => {
  const k = known.get(r.c); if (k) { Object.assign(r, k); return; }
  if (!r.la) return;
  const est = await blockAt(r.la);
  for (const [a, b] of [[est - CHUNK / 2, est + CHUNK / 2], [est - CHUNK * 1.5, est - CHUNK / 2], [est + CHUNK / 2, est + CHUNK * 1.5]]) {
    const l = await rpc("eth_getLogs", [{ address: LAUNCHPAD, fromBlock: hex(Math.max(0, Math.floor(a))), toBlock: hex(Math.min(head, Math.floor(b))), topics: [T_LAUNCH, null, "0x" + pad(r.c)] }]);
    if (l.length) { r.lb = parseInt(l[0].blockNumber, 16); r.dev = "0x" + l[0].topics[3].slice(26); return; }
  }
});

const out = { head, at: new Date(headTs * 1000).toISOString(), eth: Math.round(ETH * 100) / 100, rule: `ETH or USDG paired Pons tokens with ${MIN_TRADES}+ curve trades in the last 24h, top ${KEEP} by market cap`,
  tokens: pick.map(({ t, c, s, n, q, mc, p, gr, tr, b, sl, dev, lb, la }) => ({ t, c, s, n, q, mc, p: Math.round(p * 1000) / 1000, gr, tr, b, sl, dev: dev || null, lb: lb || null, la })) };
fs.writeFileSync(OUT, JSON.stringify(out) + "\n");
console.log(`wrote ${OUT}: ${out.tokens.length} trees, ${out.tokens.filter((t) => t.lb).length} with launch info, ETH $${out.eth}`);
