# ATLAS Roots, source

The private layer of ATLAS: [atlasboard.dev/roots](https://atlasboard.dev/roots/).

| file | |
|---|---|
| `contracts/AtlasRoots.sol` | the only contract: `note(kind, to, data)` emits `Note(from, kind, to, data)`. No owner, no storage, refuses ETH. |
| `circuits/shade.circom` | Shade's zero-knowledge circuit: membership in a Poseidon Merkle tree of depth 16, plus a nullifier per scope (9,253 constraints) |
| `src/core.js` | groups from chain data, proofs, Whisper sealing, vault sealing |
| `src/ui.js` | wallet helpers for the pages; bundled to `/roots/roots.min.js` |
| `test/roots.mjs` | 25 checks: the contract on mainnet state, proofs with real ATLAS balances, Whisper, Sync |
| `test/browser.mjs` | the pages driven in a real browser |

## Shade, exactly

- A member's key is `secret = sha256("atlas.roots.shade" ‖ keccak256(signature)) mod p`, where the signature is the wallet's signature of the fixed Roots message. The public half, `Poseidon(secret)`, is published once with `note(KIND.member, 0, commitment)`.
- A group is rebuilt by anyone from the chain at a block B and a minimum M: every published key whose wallet held at least M ATLAS at B (balances from the token's Transfer events, so no archive node is needed), one key per wallet (its latest), ordered by first registration, in a Poseidon Merkle tree with zero leaves.
- A proof shows `Poseidon(secret)` is a leaf of the tree with root R, and outputs `nullifier = Poseidon(secret, scope)`. Public inputs: scope and message (both `keccak256(text) mod p`). The verifier checks the Groth16 proof and that R equals the root it rebuilt.

## Trusted setup

Phase 1: Perpetual Powers of Tau, `ppot_0080_14.ptau` (PSE). Phase 2: one ATLAS contribution, then a beacon with the hash of Robinhood Chain block 126,993,965 (`/roots/beacon.txt`). Check it yourself:

```bash
npm install
npx snarkjs zkey verify shade.r1cs ppot_0080_14.ptau ../shade.zkey
```

## Rebuild and test

```bash
npx circom2 circuits/shade.circom --r1cs --wasm -o build
node compile.cjs
NODE_USE_ENV_PROXY=1 node test/roots.mjs
```
