// Rebuilds ledger.json from Robinhood Chain: every ATLAS burn since the hourly rule started,
// checked against the creator fees it had to cover. No keys, no dependencies, read-only.
//
// Rule (from 2026-11-29 10:00 UTC): 25% of the creator fees credited to the team wallet
// is used to buy ATLAS, and everything bought is sent to the dead address.
import fs from "node:fs";

const RPC = "https://rpc.mainnet.chain.robinhood.com";
const TOKEN = "0x95dd0f4943ab2c9304004f87efcfab325c360da3";
const TEAM = "0x5834e044c11aaecca82ebbdfe9e64a45d526ce20";
const ESCROW = "0xd3afeb2a57f70ef218aa82451c51b2fb0416ac9e";
const CREDITED = "0x4e45da441832cf53bdaa69235704fc0575e68210f459ee1562911024b12967d5";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const DEAD = "0x000000000000000000000000000000000000dead";
const FROM_BLOCK = 125600000;
const RULE_START = Date.parse("2026-11-29T10:00:00Z") / 1000;
const SHARE = 4n; // 25%
const TOLERANCE = 995n; // a buy within 0.5% of the target counts as exact (wallet rounding)
const OUT = process.argv[2] || "ledger.json";

const pad = (a) => "0x" + a.slice(2).toLowerCase().padStart(64, "0");
async function rpc(method, params) {
  for (let k = 0; k < 10; k++) {
    try {
      const j = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json();
      if (j.error?.code === 429 || j.error?.code === -32005) { await new Promise((s) => setTimeout(s, 1500 * (k + 1))); continue; }
      if (j.error) throw new Error(JSON.stringify(j.error));
      return j.result;
    } catch (e) { if (k === 9) throw e; await new Promise((s) => setTimeout(s, 1500 * (k + 1))); }
  }
}
async function logs(filter, head) {
  const out = [];
  for (let a = FROM_BLOCK; a <= head; a += 29000) out.push(...(await rpc("eth_getLogs", [{ ...filter, fromBlock: "0x" + a.toString(16), toBlock: "0x" + Math.min(head, a + 28999).toString(16) }])));
  return out;
}
const times = new Map();
async function time(block) {
  if (!times.has(block)) times.set(block, parseInt((await rpc("eth_getBlockByNumber", ["0x" + block.toString(16), false])).timestamp, 16));
  return times.get(block);
}
const bn = (l) => parseInt(l.blockNumber, 16);
const eth = (wei) => Number(wei) / 1e18;
const tok = (raw) => Number(raw / 10n ** 15n) / 1000;

const head = parseInt(await rpc("eth_blockNumber", []), 16);
const [credits, burnLogs, inLogs] = await Promise.all([
  logs({ address: ESCROW, topics: [CREDITED, pad(TEAM)] }, head),
  logs({ address: TOKEN, topics: [TRANSFER, pad(TEAM), pad(DEAD)] }, head),
  logs({ address: TOKEN, topics: [TRANSFER, null, pad(TEAM)] }, head),
]);

// buys: ATLAS arriving in the team wallet in a transaction the team wallet sent with ETH
const buys = [];
for (const l of inLogs) {
  const tx = await rpc("eth_getTransactionByHash", [l.transactionHash]);
  if (tx.from.toLowerCase() !== TEAM || BigInt(tx.value) === 0n) continue;
  buys.push({ block: bn(l), tx: l.transactionHash, eth: BigInt(tx.value), atlas: BigInt(l.data) });
}
const fees = credits.map((l) => ({ block: bn(l), wei: BigInt(l.data.slice(0, 66)) }));
const burns = burnLogs.map((l) => ({ block: bn(l), tx: l.transactionHash, atlas: BigInt(l.data) })).sort((a, b) => a.block - b.block);

// the rule covers every burn from 10:00 UTC on 29 Nov. The first one settles the fees
// credited since the burn before it, so each burn is checked against the fees since the previous burn.
const ruleBurns = [];
let prev = FROM_BLOCK;
for (const b of burns) { if ((await time(b.block)) >= RULE_START) ruleBurns.push(b); else prev = b.block; }

const rows = [];
for (const b of ruleBurns) {
  const inWin = (x) => x.block > prev && x.block <= b.block;
  const feeWei = fees.filter(inWin).reduce((s, f) => s + f.wei, 0n);
  const due = feeWei / SHARE;
  const bought = buys.filter(inWin);
  const boughtWei = bought.reduce((s, x) => s + x.eth, 0n);
  const status = due === 0n ? "extra" : boughtWei * 1000n >= due * TOLERANCE ? "kept" : "short";
  rows.push({
    n: rows.length + 1,
    from: new Date((await time(prev)) * 1000).toISOString(),
    at: new Date((await time(b.block)) * 1000).toISOString(),
    feesEth: eth(feeWei), dueEth: eth(due), boughtEth: eth(boughtWei),
    burned: tok(b.atlas), status,
    buyTx: bought.at(-1)?.tx || null, burnTx: b.tx, block: b.block,
  });
  prev = b.block;
}
const pendingFees = fees.filter((f) => f.block > prev).reduce((s, f) => s + f.wei, 0n);
const supply = BigInt(await rpc("eth_call", [{ to: TOKEN, data: "0x18160ddd" }, "latest"]));
const dead = BigInt(await rpc("eth_call", [{ to: TOKEN, data: "0x70a08231" + pad(DEAD).slice(2) }, "latest"]));
const checked = rows.filter((r) => r.status !== "extra");
const out = {
  updated: new Date((await time(head)) * 1000).toISOString(), block: head,
  rule: { since: new Date(RULE_START * 1000).toISOString(), share: 0.25, text: "25% of the creator fees credited to the team wallet buys ATLAS, and all of it is sent to the dead address." },
  addresses: { token: TOKEN, team: TEAM, escrow: ESCROW, dead: "0x000000000000000000000000000000000000dEaD" },
  totals: {
    burns: rows.length, kept: checked.filter((r) => r.status === "kept").length, checked: checked.length,
    feesEth: rows.reduce((s, r) => s + r.feesEth, 0), dueEth: rows.reduce((s, r) => s + r.dueEth, 0), boughtEth: rows.reduce((s, r) => s + r.boughtEth, 0),
    burnedSinceRule: rows.reduce((s, r) => s + r.burned, 0), deadTotal: tok(dead), supply: tok(supply), deadPct: Number((dead * 1000000n) / supply) / 10000,
  },
  pending: { feesEth: eth(pendingFees), dueEth: eth(pendingFees / SHARE), since: rows.length ? rows.at(-1).at : null },
  rows: rows.reverse(),
};
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log(`ledger · ${out.totals.kept}/${out.totals.checked} kept · ${out.totals.burns} burns · pending ${out.pending.dueEth.toFixed(6)} ETH due · dead ${out.totals.deadPct}%`);
