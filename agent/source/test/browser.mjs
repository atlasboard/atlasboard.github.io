// The Agent page in a real browser. Wallet: the ATLAS team wallet, simulated — each "sent" transaction is
// executed with eth_simulateV1 on top of the earlier ones, on real mainnet state. AI: the OpenRouter call is
// routed to a real model (Phala's OpenAI-compatible endpoint).
import { createRequire } from "node:module"; const { chromium } = createRequire(import.meta.url)("playwright");
const TEAM = "0x5834e044c11aaecca82ebbdfe9e64a45d526ce20", RPC = "https://rpc.mainnet.chain.robinhood.com";
const ok = (l, c, x = "") => { console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); if (!c) process.exitCode = 1; };
const rpc = async (m, p) => (await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: m, params: p }) })).json());
const sent = [], receipts = {};
const b = await chromium.launch({ proxy: { server: process.env.HTTPS_PROXY, bypass: "127.0.0.1" } });
const ctx = await b.newContext({ viewport: { width: 1360, height: 1000 } });
await ctx.route("https://openrouter.ai/api/v1/models", (r) => r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ data: [{ id: "z-ai/glm-5.3-flash", name: "GLM 5.3 Flash (test)", supported_parameters: ["tools"], pricing: { prompt: "0" } }] }) }));
await ctx.route("https://openrouter.ai/api/v1/chat/completions", async (r) => { const body = JSON.parse(r.request().postData()); const up = await fetch("https://inference.phala.com/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer injected" }, body: JSON.stringify(body) }); r.fulfill({ status: up.status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: Buffer.from(await up.arrayBuffer()) }); });
await ctx.route(RPC + "/**", async (route) => { const q = JSON.parse(route.request().postData()); const rep = (res) => route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ jsonrpc: "2.0", id: q.id, result: res }) });
  if (q.method === "eth_getTransactionReceipt" && receipts[q.params[0]]) return rep(receipts[q.params[0]]);
  // after a simulated send, single-step simulations must see the earlier sends: run them as a bundle
  if ((q.method === "eth_call" || q.method === "eth_estimateGas") && sent.length) { const c = q.params[0]; const r = await rpc("eth_simulateV1", [{ blockStateCalls: [{ calls: [...sent, { from: c.from, to: c.to, data: c.data, value: c.value || "0x0" }] }], validation: false }, "latest"]); const last = r.result[0].calls.at(-1); if (last.status !== "0x1") return route.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ jsonrpc: "2.0", id: q.id, error: { code: 3, message: "execution reverted" } }) }); return rep(q.method === "eth_call" ? last.returnData : last.gasUsed); }
  return route.continue(); });
await ctx.exposeFunction("__w", async (m, p) => {
  if (m === "eth_requestAccounts" || m === "eth_accounts") return [TEAM]; if (m === "eth_chainId") return "0x1237";
  if (m === "eth_sendTransaction") { const t = p[0]; const call = { from: t.from, to: t.to, data: t.data, value: t.value || "0x0" }; const r = await rpc("eth_simulateV1", [{ blockStateCalls: [{ calls: [...sent, call] }], validation: false, traceTransfers: true }, "latest"]); const res = r.result[0].calls.at(-1); sent.push(call); const h = "0x" + (0xabc000 + sent.length).toString(16).padStart(64, "0"); receipts[h] = { status: res.status, blockNumber: "0x1", logs: res.logs }; return h; }
  throw new Error("unsupported " + m); });
await ctx.addInitScript(() => { window.ethereum = { request: ({ method, params }) => window.__w(method, params || []) }; });
const p = await ctx.newPage(); p.on("pageerror", (e) => console.log("PAGEERROR", e.message));
await p.goto("http://127.0.0.1:8866/agent/"); await p.waitForTimeout(1500);
console.log("· recipe, no AI");
await p.click("#conn"); await p.waitForFunction(() => /team wallet/.test(document.getElementById("who").textContent));
await p.click("#recipe"); await p.waitForFunction(() => /works on mainnet|fails in simulation/.test(document.getElementById("say").textContent), null, { timeout: 120000 });
ok("burn plan built and the whole bundle simulates", /works on mainnet/.test(await p.textContent("#say")), (await p.$$eval(".step .h span", (x) => x.map((e) => e.textContent))).join(" | "));
ok("net change shown", /ETH/.test(await p.textContent("#net")), (await p.textContent("#net")).replace(/\s+/g, " "));
await p.screenshot({ path: "test/shot-plan.png" });
console.log("· sign step by step");
await p.click("#exec"); await p.waitForFunction(() => /every step is done|reverted|rror/.test(document.getElementById("say").textContent), null, { timeout: 180000 });
ok("claim, swap, burn signed in order; the burn used the swap's real output", /every step is done/.test(await p.textContent("#say")) && sent.length === 3 && sent[2].data.startsWith("0xa9059cbb") && sent[2].data.includes("dead"), await p.textContent("#say"));
const swapOut = receipts["0x" + (0xabc002).toString(16).padStart(64, "0")].logs.filter((l) => l.topics[0] === "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" && l.address.toLowerCase() === "0x95dd0f4943ab2c9304004f87efcfab325c360da3" && l.topics[2].endsWith(TEAM.slice(2))).map((l) => BigInt(l.data))[0];
ok("burn amount = ATLAS the swap delivered", swapOut && BigInt("0x" + sent[2].data.slice(-64)) === swapOut, String(swapOut));
await p.screenshot({ path: "test/shot-done.png" });
console.log("· the AI path");
sent.length = 0;
const p2 = await ctx.newPage(); await p2.goto("http://127.0.0.1:8866/agent/"); await p2.waitForTimeout(1200);
await p2.fill("#key", "sk-or-test"); await p2.fill("#ask", "Swap 0.0004 ETH to ATLAS and burn everything I get."); await p2.click("#go");
await p2.waitForFunction(() => /works on mainnet|fails in simulation/.test(document.getElementById("say").textContent) || document.querySelector(".m.err"), null, { timeout: 180000 });
ok("the model planned swap + burn and it simulates", /works on mainnet/.test(await p2.textContent("#say")), (await p2.$$eval(".step .h span", (x) => x.map((e) => e.textContent))).join(" | "));
await p2.screenshot({ path: "test/shot-ai.png" });
console.log("· standing order");
await p2.selectOption("#otype", "burn"); await p2.fill("#omin", "0.0001"); await p2.click("#oadd");
await p2.waitForFunction(() => /owed/.test(document.getElementById("olist").textContent), null, { timeout: 120000 });
ok("burn-due order checks the chain", /owed/.test(await p2.textContent("#olist")), (await p2.textContent("#olist")).replace(/\s+/g, " ").slice(0, 120));
const m = await ctx.newPage(); await m.setViewportSize({ width: 390, height: 844 }); await m.goto("http://127.0.0.1:8866/agent/"); await m.waitForTimeout(800);
ok("phone width", (await m.evaluate(() => document.documentElement.scrollWidth)) <= 390); await m.screenshot({ path: "test/shot-mobile.png" });
await b.close();
