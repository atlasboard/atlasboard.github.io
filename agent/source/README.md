# ATLAS Agent, source

[atlasboard.dev/agent](https://atlasboard.dev/agent/): say what you want on Robinhood Chain; an AI model plans the steps with ATLAS tools, the whole plan is simulated on mainnet, and you sign each transaction in your own wallet. No key on any server.

| file | |
|---|---|
| `src/core.js` | chain reads, the ATLAS burn status, KyberSwap quotes and builds, plans, bundle simulation (`eth_simulateV1`), step-by-step execution |
| `src/agent.js` | the tool-calling loop (OpenAI-compatible) and the agent's tools; bundled to `/agent/agent.min.js` |
| `test/burn.mjs` | this hour's ATLAS burn (claim, buy 25%, burn what was bought) simulated from the team wallet on mainnet state |
| `test/agent.mjs` | the loop with a real model: burn recipe, swap-and-burn, a refused unaffordable transfer, a read-only question (8 checks) |
| `test/browser.mjs` | the page in a real browser: recipe, simulation, signing step by step with the burn using the swap's real output, the AI path, a standing order |

## Tools the model can call

Read: `read_wallet`, `read_token`, `atlas_burn_status`, `quote_swap`. Plan: `plan_claim_fees`, `plan_swap` (KyberSwap; exact-amount approval when paying with a token), `plan_transfer`, `plan_burn` (an amount, or everything the previous swap bought), `plan_seal`, `plan_atlas_burn`, `clear_plan`.

Planning tools only add steps. Every step is built from live chain data, the plan is simulated as one bundle so later steps see earlier ones, and at signing time each step is built again from the real receipts of the steps before it and simulated alone before the wallet asks.

## The ATLAS burn rule, as a recipe

`burnStatus()` reads the team wallet's last ATLAS transfer to the dead address, sums the Pons escrow `Credited` events since then, and takes 25%. `burnPlan()` turns that into: `claim()` on the escrow, a KyberSwap ETH → ATLAS swap of exactly the owed share, and a transfer to `0x…dEaD` of exactly what the swap delivered.
