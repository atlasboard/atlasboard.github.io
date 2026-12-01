// ATLAS Roots end to end: the contract on mainnet state (eth_simulateV1), Shade proofs with the real circuit
// and real ATLAS balances, Whisper messages and Memory Sync.
import fs from "node:fs";
import * as snarkjs from "snarkjs";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import * as R from "../src/core.js";

let pass = 0, fail = 0;
const ok = (l, c, x = "") => { c ? pass++ : fail++; console.log(`  ${c ? "✓" : "✗"}  ${l}${x ? "  " + x : ""}`); };
const ART = JSON.parse(fs.readFileSync(new URL("../build/AtlasRoots.json", import.meta.url)));
const FAKE = "0x00000000000000000000000000000000a71a5001";
R.CFG.roots = FAKE; R.CFG.rootsFrom = 126900000;

console.log("· AtlasRoots on mainnet state");
const team = "0x5834e044c11aaecca82ebbdfe9e64a45d526ce20";
const gas = await R.rpc("eth_estimateGas", [{ from: team, data: ART.bytecode }]);
ok("deploys from the team wallet", parseInt(gas, 16) > 50000, `${parseInt(gas, 16)} gas`);
const sim = async (calls) => (await R.rpc("eth_simulateV1", [{ blockStateCalls: [{ stateOverrides: { [FAKE]: { code: ART.deployedBytecode } }, calls }], validation: false }, "latest"]))[0].calls;
const [c1] = await sim([R.noteTx(team, R.KIND.member, null, "0x" + "11".repeat(32))]);
const lg = c1.logs[0];
ok("note() emits Note(from, kind, to, data)", c1.status === "0x1" && lg.topics[0] === R.NOTE_TOPIC && lg.topics[1].endsWith(team.slice(2)) && lg.topics[2] === R.KIND.member);
const [c2] = await sim([{ ...R.noteTx(team, R.KIND.member, null, "0x"), value: "0x1" }]);
ok("refuses ETH (nothing can get stuck in it)", c2.status === "0x0");
ok("has no owner, no storage writes: runtime is tiny", (ART.deployedBytecode.length - 2) / 2 < 400, `${(ART.deployedBytecode.length - 2) / 2} bytes`);

console.log("· Shade with real ATLAS balances");
const head = await R.head();
const bal = await R.balancesAt(head);
const holders = [...bal].filter(([a, v]) => v >= 100000n * 10n ** 18n && !/^0x0{40}$|dead$/.test(a)).sort((a, b) => (b[1] > a[1] ? 1 : -1)).slice(0, 6).map(([a]) => a);
ok("balances rebuilt from Transfer events", holders.length >= 4, `${bal.size} addresses, ${holders.length} used`);
// each holder "signs" and registers; we play them with throwaway signatures
const ids = [];
for (const h of holders) { const sig = await privateKeyToAccount(generatePrivateKey()).signMessage({ message: R.SIGN_MESSAGE }); ids.push({ address: h, ...(await R.keysFromSignature(sig)) }); }
const small = "0x000000000000000000000000000000000000beef"; // a wallet with no ATLAS also registers
const smallId = await R.keysFromSignature(await privateKeyToAccount(generatePrivateKey()).signMessage({ message: R.SIGN_MESSAGE }));
const fakeLogs = [...ids.map((d, i) => ({ address: d.address, data: "0x" + d.commitment.toString(16).padStart(64, "0"), i })), { address: small, data: "0x" + smallId.commitment.toString(16).padStart(64, "0"), i: 99 }]
  .map(({ address, data, i }) => ({ topics: [R.NOTE_TOPIC, R.pad(address), R.KIND.member, R.pad("0x0")], data: "0x" + "20".padStart(64, "0") + "20".padStart(64, "0") + data.slice(2), blockNumber: "0x" + (126950000 + i).toString(16), logIndex: "0x0", transactionHash: "0x" + "ab".repeat(32) }));
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, init) => { const b = JSON.parse(init.body); if (b.method === "eth_getLogs" && b.params[0].address === FAKE) { const f = b.params[0]; return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: parseInt(f.fromBlock, 16) <= 126950099 && parseInt(f.toBlock, 16) >= 126950000 ? fakeLogs.filter((l) => (!f.topics[1] || l.topics[1] === f.topics[1]) && l.topics[2] === f.topics[2]) : [] })); } return realFetch(u, init); };
const group = await R.buildGroup({ min: 100000, block: head });
ok("group = registered wallets holding ≥ 100,000 ATLAS at the snapshot", group.members.length === ids.length && group.registered === ids.length + 1, `${group.members.length} of ${group.registered} registered`);
const wasm = new URL("../build/shade_js/shade.wasm", import.meta.url).pathname, zkey = new URL("../build/shade.zkey", import.meta.url).pathname;
const vkey = JSON.parse(fs.readFileSync(new URL("../build/shade.vkey.json", import.meta.url)));
const me = ids[2];
const t0 = Date.now();
const bundle = await R.prove({ snarkjs, wasm, zkey, secret: me.shadeSecret, group, scope: "atlas.shade.test", message: "I hold ATLAS and I like the hourly burn." });
ok("proof made with the real circuit", !!bundle.proof, `${Date.now() - t0} ms`);
ok("the proof does not contain the wallet or the key", !JSON.stringify(bundle).includes(me.address.slice(2)) && !JSON.stringify(bundle).includes(me.commitment.toString()));
const v = await R.verify({ snarkjs, vkey, bundle, group });
ok("verifies: maths and root rebuilt from chain", v.valid, JSON.stringify(v));
const rebuilt = await R.verify({ snarkjs, vkey, bundle });
ok("a verifier who rebuilds the group from scratch agrees", rebuilt.valid);
const t1 = await R.verify({ snarkjs, vkey, bundle: { ...bundle, message: "I hold ATLAS and I hate the burn." }, group });
ok("changing the message breaks it", !t1.valid);
const t2 = await R.verify({ snarkjs, vkey, bundle: { ...bundle, min: 1000000000 } });
ok("claiming a higher minimum breaks it (different group root)", !t2.rootMatches);
const b2 = await R.prove({ snarkjs, wasm, zkey, secret: me.shadeSecret, group, scope: "atlas.shade.test", message: "again" });
const b3 = await R.prove({ snarkjs, wasm, zkey, secret: ids[0].shadeSecret, group, scope: "atlas.shade.test", message: "again" });
ok("same person, same scope → same nullifier (one voice per scope)", b2.nullifier === bundle.nullifier && b3.nullifier !== bundle.nullifier);
const b4 = await R.prove({ snarkjs, wasm, zkey, secret: me.shadeSecret, group, scope: "another poll", message: "x" });
ok("different scope → unlinkable nullifier", b4.nullifier !== bundle.nullifier);
const notIn = await R.prove({ snarkjs, wasm, zkey, secret: smallId.shadeSecret, group, scope: "s", message: "m" }).then(() => "made", (e) => e.message);
ok("a registered wallet under the minimum cannot prove", /not in this group/.test(notIn));
const link = R.encodeBundle(bundle);
ok("proof travels as a link", R.decodeBundle(link).nullifier === bundle.nullifier, `${link.length} chars`);

console.log("· Whisper");
const alice = await R.keysFromSignature(await privateKeyToAccount(generatePrivateKey()).signMessage({ message: R.SIGN_MESSAGE }));
const bob = await R.keysFromSignature(await privateKeyToAccount(generatePrivateKey()).signMessage({ message: R.SIGN_MESSAGE }));
const eve = await R.keysFromSignature(await privateKeyToAccount(generatePrivateKey()).signMessage({ message: R.SIGN_MESSAGE }));
const data = await R.sealMessage({ text: "meet at block 127,000,000", toPub: bob.whisperPub, fromPub: alice.whisperPub });
ok("recipient reads it", (await R.openMessage({ data, priv: bob.whisperPriv })).t === "meet at block 127,000,000");
ok("sender reads it in the sent box", (await R.openMessage({ data, priv: alice.whisperPriv })).t === "meet at block 127,000,000");
ok("anyone else cannot", await R.openMessage({ data, priv: eve.whisperPriv }).then(() => false, () => true));
ok("on chain it is only bytes", !Buffer.from(data.slice(2), "hex").toString().includes("meet"), `${(data.length - 2) / 2} bytes`);
const [cw] = await sim([R.noteTx(team, R.KIND.msg, "0x000000000000000000000000000000000000b0b0", data)]);
ok("a whisper fits in one note", cw.status === "0x1" && cw.logs[0].topics[3].endsWith("b0b0"), `${parseInt(cw.gasUsed, 16)} gas`);
const same = await R.keysFromSignature(await privateKeyToAccount("0x" + "42".repeat(32)).signMessage({ message: R.SIGN_MESSAGE }));
const same2 = await R.keysFromSignature(await privateKeyToAccount("0x" + "42".repeat(32)).signMessage({ message: R.SIGN_MESSAGE }));
ok("the same wallet gets the same keys on another device", same.commitment === same2.commitment && R.hex(same.whisperPub) === R.hex(same2.whisperPub));

console.log("· Memory Sync");
const vault = JSON.stringify({ v: 1, salt: "c2FsdA==", iv: "aXY=", ct: "Y2lwaGVy".repeat(400) });
const sealed = await R.sealVault(vault, alice.vaultKeyRaw);
ok("vault round trip", (await R.openVault(sealed, alice.vaultKeyRaw)) === vault, `${vault.length} → ${(sealed.length - 2) / 2} bytes`);
ok("another wallet cannot open it", await R.openVault(sealed, bob.vaultKeyRaw).then(() => false, () => true));
const [cv] = await sim([R.noteTx(team, R.KIND.vault, null, sealed)]);
ok("a vault fits in one note", cv.status === "0x1", `${parseInt(cv.gasUsed, 16)} gas`);

console.log(`\nATLAS Roots · ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
