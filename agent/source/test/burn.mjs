import * as A from "../src/core.js";
const st = await A.burnStatus();
console.log("burns", st.burns, "last", st.lastBurn?.tx.slice(0,12), new Date(st.lastBurn.time*1000).toISOString(), "credits", st.credits, "fees", A.fromUnits(st.fees,18,6), "owed", A.fromUnits(st.owed,18,6), "claimable", A.fromUnits(st.claimable,18,6));
const plan = await A.burnPlan(A.CFG.team, { status: st });
plan.steps.forEach((s,i)=>console.log(i+1, s.label));
const sim = await A.simulate(plan);
console.log("ok", sim.ok);
sim.results.forEach((r,i)=>console.log(" step", i+1, r.ok, r.gas, r.error||"", (r.moves||[]).map(m=>`${m.to===plan.from?"+":"-"}${m.amount} ${m.token.slice(0,8)}`).join(" ")));
for (const [k,v] of sim.net) { const m = await A.tokenMeta(k); console.log(" net", m.symbol, A.fromUnits(v, m.decimals, 6)); }
