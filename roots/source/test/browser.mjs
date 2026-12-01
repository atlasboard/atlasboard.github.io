import { createRequire } from "node:module"; const { chromium } = createRequire(import.meta.url)("playwright");
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import * as R from "../src/core.js";
const FAKE = "0x00000000000000000000000000000000a71a5001"; R.CFG.roots = FAKE; R.CFG.rootsFrom = 126900000;
const store = []; let blk = 126995000, nh = 0; const receipts = {};
const ok = (l, c, x = "") => { console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); if (!c) process.exitCode = 1; };
// real holders to play
const bal = await R.balancesAt(await R.head());
const H = [...bal].filter(([a, v]) => v >= 100000n * 10n ** 18n && !/^0x0{40}$|dead$/.test(a)).sort((a, b) => (b[1] > a[1] ? 1 : -1)).map(([a]) => a);
const addNote = (from, kind, to, data) => { const d = data.slice(2), len = d.length / 2; store.push({ address: FAKE, topics: [R.NOTE_TOPIC, R.pad(from), kind, to], data: "0x" + "20".padStart(64, "0") + len.toString(16).padStart(64, "0") + d.padEnd(Math.ceil(len / 32) * 64, "0"), blockNumber: "0x" + (blk++).toString(16), logIndex: "0x0", transactionHash: "0x" + (++nh).toString(16).padStart(64, "0") }); };
for (const h of H.slice(1, 4)) { const k = await R.keysFromSignature(await privateKeyToAccount(generatePrivateKey()).signMessage({ message: R.SIGN_MESSAGE })); addNote(h, R.KIND.member, R.pad("0x0"), "0x" + k.commitment.toString(16).padStart(64, "0")); }
const wallets = { A: { addr: H[0], key: generatePrivateKey() }, B: { addr: H[4] || "0x000000000000000000000000000000000000b0b0", key: generatePrivateKey() } };
let cur = "A";
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1300, height: 950 } });
await ctx.route("https://rpc.mainnet.chain.robinhood.com/**", async (route) => {
  const b = JSON.parse(route.request().postData());
  const reply = (result) => route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ jsonrpc: "2.0", id: b.id, result }) });
  if (b.method === "eth_getLogs" && b.params[0].address === FAKE) { const f = b.params[0], lo = parseInt(f.fromBlock, 16), hi = parseInt(f.toBlock, 16); return reply(store.filter((l) => { const n = parseInt(l.blockNumber, 16); return n >= lo && n <= hi && f.topics.every((t, i) => !t || l.topics[i] === t); })); }
  if (b.method === "eth_call" && b.params[0].to === FAKE) return reply("0x");
  if (b.method === "eth_getTransactionReceipt" && receipts[b.params[0]]) return reply(receipts[b.params[0]]);
  if (b.method === "eth_blockNumber") { const r = await fetch("https://rpc.mainnet.chain.robinhood.com", { method: "POST", headers: { "content-type": "application/json" }, body: route.request().postData() }); const j = await r.json(); j.result = "0x" + Math.max(parseInt(j.result, 16), blk + 5).toString(16); return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(j) }); }
  return route.continue();
});
await ctx.exposeFunction("__wallet", async (method, params) => {
  const w = wallets[cur], acct = privateKeyToAccount(w.key);
  if (method === "eth_requestAccounts" || method === "eth_accounts") return [w.addr];
  if (method === "eth_chainId") return "0x1237";
  if (method === "personal_sign") return acct.signMessage({ message: { raw: params[0] } });
  if (method === "eth_sendTransaction") { const d = params[0].data.slice(10), kind = "0x" + d.slice(0, 64), to = "0x" + d.slice(64, 128), len = parseInt(d.slice(192, 256), 16); addNote(w.addr, kind, to, "0x" + d.slice(256, 256 + len * 2)); const h = store.at(-1).transactionHash; receipts[h] = { status: "0x1", blockNumber: store.at(-1).blockNumber }; return h; }
  throw new Error("unsupported " + method);
});
await ctx.addInitScript(() => { window.ethereum = { request: ({ method, params }) => window.__wallet(method, params || []) }; });
const page = await ctx.newPage(); page.on("pageerror", (e) => console.log("PAGEERROR", e.message));
const B = "http://127.0.0.1:8844";
const waitSay = (id, re, t = 90000) => page.waitForFunction(([i, r]) => new RegExp(r).test(document.getElementById(i).textContent), [id, re], { timeout: t });

console.log("· Shade");
await page.goto(B + "/roots/shade/"); await page.click("#joinBtn"); await waitSay("joinSay", "Joined in block|Already");
ok("join: one note from the wallet", store.filter((l) => l.topics[1] === R.pad(wallets.A.addr) && l.topics[2] === R.KIND.member).length === 1, await page.textContent("#jText"));
await page.click('.tabs button[data-t=prove]'); await page.fill("#msgIn", "A holder says: keep the hourly burn."); await page.click("#proveBtn");
await waitSay("proveSay", "Proof made|not|Only", 120000);
ok("proof made and checked in the browser", /Proof made/.test(await page.textContent("#proveSay")), (await page.textContent("#proveSay")) + " · " + (await page.textContent("#gText")).slice(0, 90));
const link = await page.inputValue("#out");
ok("the link does not contain the wallet", !link.toLowerCase().includes(wallets.A.addr.slice(2)), link.length + " chars");
await page.screenshot({ path: "test/shot-shade-prove.png" });
const p2 = await ctx.newPage(); await p2.goto(link); await p2.waitForSelector(".result", { timeout: 90000 });
ok("someone else opens the link: VALID", /VALID SHADE PROOF/.test(await p2.textContent(".result")) && !/NOT VALID/.test(await p2.textContent(".result")), (await p2.textContent(".result")).replace(/\s+/g, " ").slice(0, 160));
await p2.screenshot({ path: "test/shot-shade-verify.png", fullPage: false });
const bad = link.replace(/#p=([\w-]+)/, (m, s) => "#p=" + R.encodeBundle({ ...R.decodeBundle(s), message: "A holder says: stop the burn." }));
const p3 = await ctx.newPage(); await p3.goto(bad); await p3.waitForSelector(".result", { timeout: 90000 });
ok("an edited message shows NOT VALID", /NOT VALID/.test(await p3.textContent(".result")));

console.log("· Whisper");
cur = "B"; const pb = await ctx.newPage(); await pb.goto(B + "/roots/whisper/"); await pb.click('.tabs button[data-t=setup]'); await pb.click("#keyBtn");
await pb.waitForFunction(() => /Published in block|Already/.test(document.getElementById("keySay").textContent), null, { timeout: 60000 });
ok("B publishes a Whisper key", /Published/.test(await pb.textContent("#kText")));
cur = "A"; await page.goto(B + "/roots/whisper/?to=" + wallets.B.addr);
await waitSay("toSay", "has a Whisper key|no Whisper", 30000);
await page.fill("#body", "the snapshot is at block 127,000,000 — keep it quiet"); await page.click("#sendBtn"); await waitSay("sendSay", "Sent|rror", 60000);
const last = store.at(-1);
ok("A sends: only ciphertext goes on chain", /Sent/.test(await page.textContent("#sendSay")) && !Buffer.from(last.data.slice(2), "hex").toString().includes("snapshot"), await page.textContent("#sendSay"));
cur = "B"; await pb.goto(B + "/roots/whisper/"); await pb.evaluate(() => sessionStorage.clear()); await pb.click("#inBtn"); await pb.waitForFunction(() => /message|No whispers/.test(document.getElementById("inSay").textContent), null, { timeout: 60000 });
ok("B reads it in the inbox", /keep it quiet/.test(await pb.textContent("#inList")));
await pb.screenshot({ path: "test/shot-whisper.png" });
cur = "A"; await page.goto(B + "/roots/whisper/"); await page.click('.tabs button[data-t=sent]'); await page.click("#sentBtn"); await waitSay("sentSay", "message|haven't", 60000);
ok("A sees it in Sent", /keep it quiet/.test(await page.textContent("#sentList")));

console.log("· Sync");
await page.goto(B + "/roots/sync/"); await page.evaluate(() => localStorage.setItem("atlas.memory.v1", JSON.stringify({ v: 1, salt: "c2FsdA==", iv: "aXY=", ct: "ZW5jcnlwdGVk".repeat(50) })));
await page.reload(); const before = await page.evaluate(() => localStorage.getItem("atlas.memory.v1"));
await page.click("#saveBtn"); await waitSay("saveSay", "Saved in block|rror", 60000);
ok("vault saved as one note", /Saved/.test(await page.textContent("#saveSay")), await page.textContent("#saveSay"));
const fresh = await browser.newContext(); await fresh.route("https://rpc.mainnet.chain.robinhood.com/**", (r) => ctx._routes ? r.continue() : r.continue());
// new device = new page with cleared storage, same wallet
await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); }); await page.reload();
page.once("dialog", (d) => d.accept());
await page.click("#findBtn"); await waitSay("findSay", "Newest|No vault|rror", 60000); await page.click("#putBtn"); await waitSay("findSay", "Restored", 10000);
ok("restored on a clean device, byte for byte", (await page.evaluate(() => localStorage.getItem("atlas.memory.v1"))) === before);
const mob = await ctx.newPage(); await mob.setViewportSize({ width: 390, height: 844 });
for (const p of ["", "shade/", "whisper/", "sync/"]) { await mob.goto(B + "/roots/" + p); const w = await mob.evaluate(() => document.documentElement.scrollWidth); ok(`phone width ok /roots/${p}`, w <= 390, "" + w); }
await mob.goto(B + "/roots/"); await mob.screenshot({ path: "test/shot-roots-mobile.png" });
await page.setViewportSize({ width: 1300, height: 1100 }); await page.goto(B + "/roots/"); await page.screenshot({ path: "test/shot-roots.png" });
await browser.close();
