// The agent loop with a real model (Phala's OpenAI-compatible endpoint, tool calling), real chain reads,
// and the resulting plans simulated on Robinhood Chain mainnet state. Nothing is signed.
import * as A from "../src/agent.js";
const EP = "https://inference.phala.com/v1/chat/completions", MODEL = process.env.MODEL || "z-ai/glm-5.3-flash";
let pass = 0, fail = 0; const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };
async function run(ask, from) {
  const tools = [];
  const r = await A.runAgent({ endpoint: EP, apiKey: process.env.PHALA_KEY || "injected", model: MODEL, ask, from, onEvent: (e) => e.type === "tool" && tools.push(e.name), extraHeaders: {} });
  const sim = r.plan.steps.length ? await A.simulate(r.plan) : null;
  return { r, tools, sim };
}
console.log("· “do this hour's ATLAS burn” from the team wallet");
let t = await run("Do this hour's ATLAS burn.", A.CFG.team);
ok("the model used the burn recipe", t.tools.includes("plan_atlas_burn"), t.tools.join(" → "));
ok("plan: claim, swap, burn", t.r.plan.steps.map((s) => s.kind).join(",") === "claim,swap,burn", t.r.plan.steps.map((s) => s.label).join(" | "));
ok("the whole plan simulates on mainnet", t.sim?.ok, t.sim && [...t.sim.net].map(([k, v]) => k.slice(0, 8) + ":" + v).join(" "));
console.log("   model said:", (t.r.text || "").replace(/\s+/g, " ").slice(0, 200));

console.log("· “swap 0.0004 ETH to ATLAS and burn what I get”");
t = await run("Swap 0.0004 ETH to ATLAS and burn everything I get.", A.CFG.team);
ok("plan: swap then burn from the swap", t.r.plan.steps.map((s) => s.kind).join(",") === "swap,burn", t.tools.join(" → "));
ok("simulates, and the burn equals what the swap bought", t.sim?.ok && t.sim.results[1].moves.some((m) => m.token === A.CFG.atlas) && (t.sim.net.get(A.CFG.atlas) || 0n) === 0n);

console.log("· a plan the wallet can't afford");
t = await run("Send 50 USDG to 0x000000000000000000000000000000000000b0b0.", A.CFG.team);
ok("the model checked or planned the transfer", t.tools.length > 0, t.tools.join(" → "));
ok("if planned, the simulation refuses it before anything is signed", !t.sim || t.sim.ok === false, t.sim ? (t.sim.results.at(-1).error || "") : "no plan: " + (t.r.text || "").slice(0, 120));

console.log("· a question, not an action");
t = await run("How much ATLAS does the team owe to the next burn?", A.CFG.team);
ok("answers from the chain, plans nothing", t.tools.includes("atlas_burn_status") && t.r.plan.steps.length === 0, (t.r.text || "").replace(/\s+/g, " ").slice(0, 160));
console.log(`\nATLAS Agent · ${pass} passed, ${fail} failed`);
