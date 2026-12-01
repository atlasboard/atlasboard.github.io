// ATLAS Agent: an AI model turns a sentence into a plan of transactions using ATLAS tools.
// It only reads the chain and adds steps to a plan. Nothing is signed here; the page simulates the plan
// and the person signs each step in their own wallet.
import * as A from "./core.js";
export * from "./core.js";

const SYSTEM = `You are ATLAS Agent on Robinhood Chain mainnet (chain 4663).
You turn what the person asks into a plan of on-chain steps, using only your tools. You never sign or send anything: the person reviews a simulation and signs each step in their own wallet.
Rules:
- Read before you plan: check balances and the burn status with tools instead of guessing.
- Amounts are plain decimal strings in whole tokens, e.g. "0.01". Tokens: ETH, ATLAS, USDG or a 0x address.
- To burn what a swap bought, call plan_burn with from_swap set to true right after plan_swap.
- For the ATLAS hourly burn rule, call plan_atlas_burn; it claims, buys exactly the owed share and burns it.
- Never invent addresses. If something is missing or unclear, ask one short question instead of planning.
- No price predictions, no investment advice. Times in UTC.
- When the plan is ready, reply with a short summary of the steps (no more tool calls).`;

export const TOOLS = [
  { name: "read_wallet", description: "ETH, USDG and ATLAS balances of an address (default: the connected wallet), and its claimable Pons creator fees.", parameters: { type: "object", properties: { address: { type: "string" } } } },
  { name: "read_token", description: "Symbol, decimals and the connected wallet's balance of a token.", parameters: { type: "object", properties: { token: { type: "string" } }, required: ["token"] } },
  { name: "atlas_burn_status", description: "For the ATLAS burn rule: fees credited to the ATLAS team wallet since its last burn, the 25% owed, and what can be claimed.", parameters: { type: "object", properties: {} } },
  { name: "quote_swap", description: "Quote a swap on KyberSwap without planning it.", parameters: { type: "object", properties: { token_in: { type: "string" }, token_out: { type: "string" }, amount: { type: "string" } }, required: ["token_in", "token_out", "amount"] } },
  { name: "plan_claim_fees", description: "Add a step: claim the connected wallet's creator fees from the Pons escrow.", parameters: { type: "object", properties: {} } },
  { name: "plan_swap", description: "Add a swap step (KyberSwap). An exact-amount approval is added first when paying with a token.", parameters: { type: "object", properties: { token_in: { type: "string" }, token_out: { type: "string" }, amount: { type: "string" }, slippage_percent: { type: "number" } }, required: ["token_in", "token_out", "amount"] } },
  { name: "plan_transfer", description: "Add a step: send a token or ETH to an address.", parameters: { type: "object", properties: { token: { type: "string" }, to: { type: "string" }, amount: { type: "string" } }, required: ["token", "to", "amount"] } },
  { name: "plan_burn", description: "Add a step: send a token to the dead address. Either an amount, or from_swap=true for everything the previous swap bought.", parameters: { type: "object", properties: { token: { type: "string" }, amount: { type: "string" }, from_swap: { type: "boolean" } }, required: ["token"] } },
  { name: "plan_seal", description: "Add a step: stamp a SHA-256 fingerprint of a text on chain (0 ETH transaction to yourself), to prove later that the text existed.", parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "plan_atlas_burn", description: "Replace the plan with this hour's ATLAS burn for the team wallet: claim fees, buy ATLAS with exactly 25% of the fees since the last burn, burn it.", parameters: { type: "object", properties: { slippage_percent: { type: "number" } } } },
  { name: "clear_plan", description: "Remove every step from the plan.", parameters: { type: "object", properties: {} } },
];

async function money(token, v) { const m = await A.tokenMeta(token); return `${A.fromUnits(v, m.decimals, 8)} ${m.symbol}`; }

/** Run one tool against the plan. Returns a JSON-able result for the model. */
export async function runTool(name, args, state) {
  const me = state.plan.from;
  switch (name) {
    case "read_wallet": {
      const who = A.isAddr(args.address) ? A.lc(args.address) : me;
      const [eth, usdg, atlas, fees] = await Promise.all([A.balanceOf(A.CFG.native, who), A.balanceOf(A.CFG.usdg, who), A.balanceOf(A.CFG.atlas, who), A.rpc("eth_call", [{ to: A.CFG.escrow, data: A.sel("balanceOf(address)") + A.pad32(who) }, "latest"])]);
      return { address: who, ETH: await money(A.CFG.native, eth), USDG: await money(A.CFG.usdg, usdg), ATLAS: await money(A.CFG.atlas, atlas), claimable_pons_fees: await money(A.CFG.native, BigInt(fees)) };
    }
    case "read_token": { const t = await A.resolveToken(args.token); const m = await A.tokenMeta(t); return { token: t, symbol: m.symbol, decimals: m.decimals, your_balance: await money(t, await A.balanceOf(t, me)) }; }
    case "atlas_burn_status": {
      const st = await A.burnStatus(); state.status = st;
      return { team_wallet: st.wallet, last_burn: st.lastBurn ? { tx: st.lastBurn.tx, at_utc: new Date(st.lastBurn.time * 1000).toISOString().slice(0, 16).replace("T", " ") } : null, fee_credits_since: st.credits, fees_since: await money(A.CFG.native, st.fees), owed_25_percent: await money(A.CFG.native, st.owed), claimable_now: await money(A.CFG.native, st.claimable), connected_wallet_is_team_wallet: me === st.wallet };
    }
    case "quote_swap": { const ti = await A.resolveToken(args.token_in), to = await A.resolveToken(args.token_out); const mi = await A.tokenMeta(ti); const q = await A.kyberQuote(ti, to, A.toUnits(args.amount, mi.decimals)); return { you_pay: `${args.amount} ${mi.symbol}`, you_get_about: await money(to, q.amountOut) }; }
    case "plan_claim_fees": A.addClaim(state.plan); return { added: "claim fees", steps: state.plan.steps.length };
    case "plan_swap": {
      const ti = await A.resolveToken(args.token_in), to = await A.resolveToken(args.token_out); const mi = await A.tokenMeta(ti);
      const s = A.addSwap(state.plan, { tokenIn: ti, tokenOut: to, amount: A.toUnits(args.amount, mi.decimals), slippageBps: Math.round(Math.min(Math.max(Number(args.slippage_percent) || 1, 0.1), 5) * 100) });
      state.lastSwap = state.plan.steps.indexOf(s); return { added: "swap", steps: state.plan.steps.length };
    }
    case "plan_transfer": {
      if (!A.isAddr(args.to)) throw new Error("to must be a full 0x address");
      const t = await A.resolveToken(args.token); const m = await A.tokenMeta(t);
      A.addTransfer(state.plan, { token: t, to: args.to, amount: A.toUnits(args.amount, m.decimals) }); return { added: "transfer", steps: state.plan.steps.length };
    }
    case "plan_burn": {
      const t = await A.resolveToken(args.token);
      if (args.from_swap) { if (state.lastSwap == null) throw new Error("plan a swap first, or give an amount"); A.addTransfer(state.plan, { token: t, amount: { fromStep: state.lastSwap }, burn: true }); }
      else { const m = await A.tokenMeta(t); A.addTransfer(state.plan, { token: t, amount: A.toUnits(args.amount, m.decimals), burn: true }); }
      return { added: "burn", steps: state.plan.steps.length };
    }
    case "plan_seal": A.addSeal(state.plan, { text: String(args.text) }); return { added: "seal", steps: state.plan.steps.length };
    case "plan_atlas_burn": {
      const p = await A.burnPlan(A.CFG.team, { slippageBps: Math.round(Math.min(Math.max(Number(args.slippage_percent) || 3, 0.5), 5) * 100) });
      if (me !== A.CFG.team) p.notes.push("This plan is for the ATLAS team wallet; it only works when that wallet is connected.");
      p.from = me === A.CFG.team ? me : A.CFG.team; state.plan = p; state.lastSwap = p.steps.findIndex((s) => s.kind === "swap");
      return { replaced_plan_with: p.steps.map((s) => s.label), notes: p.notes };
    }
    case "clear_plan": state.plan = A.newPlan(me); state.lastSwap = null; return { cleared: true };
    default: throw new Error("unknown tool " + name);
  }
}

/**
 * The loop: OpenAI-compatible chat completions with tool calling (OpenRouter from the browser; any compatible
 * endpoint in tests). onEvent receives { type: "tool" | "say", ... } for the page to show.
 */
export async function runAgent({ endpoint = "https://openrouter.ai/api/v1/chat/completions", apiKey, model, history = [], ask, from, plan, onEvent = () => {}, maxSteps = 8, extraHeaders = {} }) {
  const state = { plan: plan || A.newPlan(from), lastSwap: null };
  const messages = [{ role: "system", content: SYSTEM + `\nConnected wallet: ${state.plan.from}. ATLAS team wallet: ${A.CFG.team}.` }, ...history, { role: "user", content: ask }];
  const tools = TOOLS.map((t) => ({ type: "function", function: t }));
  for (let step = 0; step < maxSteps; step++) {
    const r = await fetch(endpoint, { method: "POST", headers: { "content-type": "application/json", ...(apiKey ? { authorization: "Bearer " + apiKey } : {}), ...extraHeaders }, body: JSON.stringify({ model, messages, tools, tool_choice: "auto", max_tokens: 1500 }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || j.error) throw new Error((j.error && (j.error.message || j.error)) || "the model answered " + r.status);
    const m = j.choices[0].message, calls = m.tool_calls || [];
    if (!calls.length) { await A.label(state.plan); onEvent({ type: "say", text: m.content || "" }); messages.push({ role: "assistant", content: m.content || "" }); return { text: m.content || "", plan: state.plan, messages: messages.slice(1) }; }
    messages.push({ role: "assistant", content: m.content || "", tool_calls: calls });
    for (const c of calls) {
      let args = {}; try { args = JSON.parse(c.function.arguments || "{}"); } catch {}
      let out; try { out = await runTool(c.function.name, args, state); } catch (e) { out = { error: e.message }; }
      onEvent({ type: "tool", name: c.function.name, args, out });
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out) });
    }
  }
  await A.label(state.plan);
  return { text: "I stopped after too many steps. Here is the plan so far.", plan: state.plan, messages: messages.slice(1) };
}
