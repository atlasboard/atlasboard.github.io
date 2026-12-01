// ATLAS Roots: the private layer of ATLAS. Runs in the browser (and in Node for tests).
//   Shade   prove you hold ATLAS without saying which wallet (zero-knowledge proof, Groth16)
//   Whisper encrypted messages to any 0x address, stored on Robinhood Chain as ciphertext
//   Sync    your encrypted Memory vault, carried between devices through the chain
// Every write is one call to AtlasRoots.note(kind, to, data), signed in your own wallet.
import { keccak_256 } from "@noble/hashes/sha3";
import { poseidon1 } from "poseidon-lite/poseidon1";
import { poseidon2 } from "poseidon-lite/poseidon2";
import { x25519 } from "@noble/curves/ed25519";

const te0 = new TextEncoder();
const hex0 = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const toBytes = (v) => (typeof v === "string" && /^0x/.test(v) ? new Uint8Array((v.slice(2).match(/.{2}/g) || []).map((x) => parseInt(x, 16))) : te0.encode(String(v)));
const keccak256 = (v) => "0x" + hex0(keccak_256(typeof v === "string" ? toBytes(v) : v));
const toHex = (b) => "0x" + hex0(b);
const pad = (h) => "0x" + String(h).replace(/^0x/, "").toLowerCase().padStart(64, "0");
const NOTE_SELECTOR = keccak256(te0.encode("note(bytes32,bytes32,bytes)")).slice(0, 10);
function encodeNote(kind, to, data) {
  const d = String(data).replace(/^0x/, ""), len = d.length / 2;
  return NOTE_SELECTOR + kind.slice(2) + to.slice(2) + (96).toString(16).padStart(64, "0") + len.toString(16).padStart(64, "0") + d.padEnd(Math.ceil(len / 32) * 64, "0");
}
export const CFG = {
  rpc: "https://rpc.mainnet.chain.robinhood.com",
  chainId: 4663,
  atlas: "0x95dd0f4943ab2c9304004f87efcfab325c360da3",
  atlasFrom: 125606452,       // first ATLAS transfer
  roots: "0x8e4fcb517b0ea43bd9265ba149f7a430c4c35d6e", // AtlasRoots on Robinhood Chain (Sourcify exact match)
  rootsFrom: 127004441,
  depth: 16,
};
export const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const KIND = {
  member: keccak256(toBytes("atlas.roots.shade.member.v1")),
  key: keccak256(toBytes("atlas.roots.whisper.key.v1")),
  msg: keccak256(toBytes("atlas.roots.whisper.msg.v1")),
  vault: keccak256(toBytes("atlas.roots.memory.vault.v1")),
};
export const NOTE_TOPIC = keccak256(toBytes("Note(address,bytes32,bytes32,bytes)"));
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const SIGN_MESSAGE = "ATLAS Roots key v1\n\nSigning this makes your private keys for Shade, Whisper and Memory Sync, on this device. It costs nothing and sends nothing.\n\nOnly sign this on atlasboard.dev.";

const te = new TextEncoder(), td = new TextDecoder();
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const unhex = (h) => new Uint8Array((String(h).replace(/^0x/, "").match(/.{2}/g) || []).map((x) => parseInt(x, 16)));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const rand = (n) => crypto.getRandomValues(new Uint8Array(n));
export { hex, unhex };

// ---------- chain ----------
export async function rpc(method, params) {
  for (let attempt = 0; ; attempt++) {
    let j;
    try { j = await (await fetch(CFG.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json(); }
    catch (e) { if (attempt < 4) { await new Promise((r) => setTimeout(r, 600 * 2 ** attempt)); continue; } throw e; }
    if (j.error && /too many|rate|limit|timeout/i.test(j.error.message || "") && attempt < 5) { await new Promise((r) => setTimeout(r, 700 * 2 ** attempt)); continue; }
    if (j.error) throw new Error(j.error.message || "rpc error");
    return j.result;
  }
}
export const head = async () => parseInt(await rpc("eth_blockNumber", []), 16);
export async function logs(filter, from, to) {
  const out = [];
  for (let a = from; a <= to; a += 29000) out.push(...(await rpc("eth_getLogs", [{ ...filter, fromBlock: "0x" + a.toString(16), toBlock: "0x" + Math.min(to, a + 28999).toString(16) }])));
  return out;
}
/** Notes of one kind, optionally only from one address or to one address, up to a block. */
export async function notes(kind, { from, to, upTo } = {}) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(CFG.roots) || /^0x0{40}$/.test(CFG.roots)) throw new Error("AtlasRoots is not deployed yet");
  const end = upTo ?? (await head());
  const L = await logs({ address: CFG.roots, topics: [NOTE_TOPIC, from ? pad(from.toLowerCase()) : null, kind, to ? pad(to.toLowerCase()) : null] }, CFG.rootsFrom, end);
  return L.map((l) => ({ from: "0x" + l.topics[1].slice(26), kind: l.topics[2], to: l.topics[3], data: decodeBytes(l.data), block: parseInt(l.blockNumber, 16), index: parseInt(l.logIndex, 16), tx: l.transactionHash }))
    .sort((a, b) => a.block - b.block || a.index - b.index);
}
function decodeBytes(d) { const h = d.slice(2); const len = parseInt(h.slice(64, 128), 16); return "0x" + h.slice(128, 128 + len * 2); }
/** The transaction a wallet sends for a note. Simulate it with eth_call before asking for a signature. */
export const noteTx = (from, kind, to, data) => ({ from, to: CFG.roots, data: encodeNote(kind, to ? pad(to.toLowerCase()) : pad("0x0"), data) });

// ---------- keys, from one wallet signature ----------
export async function keysFromSignature(signature) {
  const seed = toBytes(keccak256(signature));
  const sub = async (label) => new Uint8Array(await crypto.subtle.digest("SHA-256", cat(te.encode(label), seed)));
  const shadeSecret = BigInt("0x" + hex(await sub("atlas.roots.shade"))) % P;
  const whisperPriv = await sub("atlas.roots.whisper");
  const vaultKeyRaw = await sub("atlas.roots.vault");
  return { shadeSecret, commitment: poseidon1([shadeSecret]), whisperPriv, whisperPub: x25519.getPublicKey(whisperPriv), vaultKeyRaw };
}

// ---------- Shade: holder groups and zero-knowledge proofs ----------
const ZEROS = (() => { const z = [0n]; for (let i = 0; i < 32; i++) z.push(poseidon2([z[i], z[i]])); return z; })();
/** Balances of every ATLAS holder at a block, from the token's Transfer events (works without an archive node). */
const balCache = new Map();
export async function balancesAt(block) {
  if (balCache.has(block)) return balCache.get(block);
  const L = await logs({ address: CFG.atlas, topics: [TRANSFER] }, CFG.atlasFrom, block);
  const b = new Map();
  for (const l of L) { const f = "0x" + l.topics[1].slice(26), t = "0x" + l.topics[2].slice(26), v = BigInt(l.data); b.set(f, (b.get(f) || 0n) - v); b.set(t, (b.get(t) || 0n) + v); }
  balCache.set(block, b);
  return b;
}
/**
 * The group: wallets that registered a Shade key at or before `block` and held at least `min` ATLAS (whole tokens)
 * at that block. Each wallet counts once, with its latest key. Order: first registration. Anyone rebuilds the same group.
 */
export async function buildGroup({ min, block }) {
  const [reg, bal] = await Promise.all([notes(KIND.member, { upTo: block }), balancesAt(block)]);
  const floor = BigInt(min) * 10n ** 18n, latest = new Map(), first = new Map();
  for (const n of reg) { if (n.data.length !== 66) continue; const c = BigInt(n.data); if (c >= P || c === 0n) continue; latest.set(n.from, c); if (!first.has(n.from)) first.set(n.from, first.size); }
  const members = [...latest].filter(([a]) => (bal.get(a) || 0n) >= floor).sort((x, y) => first.get(x[0]) - first.get(y[0])).map(([address, commitment]) => ({ address, commitment, balance: bal.get(address) }));
  const tree = buildTree(members.map((m) => m.commitment));
  return { min: Number(min), block, members, root: tree.root, tree, registered: latest.size };
}
export function buildTree(leaves) {
  if (leaves.length > 2 ** CFG.depth) throw new Error("group too large");
  const levels = [leaves.slice()];
  for (let d = 0; d < CFG.depth; d++) {
    const cur = levels[d], next = [];
    for (let i = 0; i < Math.ceil(cur.length / 2); i++) next.push(poseidon2([cur[2 * i], cur[2 * i + 1] ?? ZEROS[d]]));
    levels.push(next);
  }
  const root = levels[CFG.depth][0] ?? ZEROS[CFG.depth];
  return { root, levels, path(i) { const el = [], ix = []; for (let d = 0; d < CFG.depth; d++) { const s = i ^ 1; el.push(levels[d][s] ?? ZEROS[d]); ix.push(i & 1); i >>= 1; } return { pathElements: el, pathIndices: ix }; } };
}
export const fieldOf = (text) => BigInt(keccak256(toBytes(String(text)))) % P;
/** Make a proof. snarkjs is passed in (window.snarkjs in the browser). */
export async function prove({ snarkjs, wasm, zkey, secret, group, scope, message }) {
  const c = poseidon1([secret]);
  const i = group.members.findIndex((m) => m.commitment === c);
  if (i < 0) throw new Error("your Shade key is not in this group (not registered before the snapshot, or under the ATLAS minimum)");
  const { pathElements, pathIndices } = group.tree.path(i);
  const input = { secret: secret.toString(), pathElements: pathElements.map(String), pathIndices: pathIndices.map(String), scope: fieldOf(scope).toString(), message: fieldOf(message).toString() };
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input, wasm, zkey);
  return { v: 1, kind: "atlas.shade", min: group.min, block: group.block, scope, message, root: publicSignals[0], nullifier: publicSignals[1], proof, groupSize: group.members.length };
}
/** Check a proof: the maths (Groth16) and that its root is the group rebuilt from the chain. */
export async function verify({ snarkjs, vkey, bundle, group }) {
  const pub = [bundle.root, bundle.nullifier, fieldOf(bundle.scope).toString(), fieldOf(bundle.message).toString()];
  const math = await snarkjs.groth16.verify(vkey, pub, bundle.proof);
  const g = group || (await buildGroup({ min: bundle.min, block: bundle.block }));
  return { math, rootMatches: g.root.toString() === String(bundle.root), groupSize: g.members.length, valid: math && g.root.toString() === String(bundle.root) };
}
export const encodeBundle = (b) => btoa(unescape(encodeURIComponent(JSON.stringify(b)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const decodeBundle = (s) => JSON.parse(decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/")))));

// ---------- sealing: x25519 + HKDF-SHA256 + AES-256-GCM ----------
async function aes(keyRaw, usage) { return crypto.subtle.importKey("raw", keyRaw, "AES-GCM", false, [usage]); }
async function hkdf(ikm, info) { const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]); return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: te.encode(info) }, k, 256)); }
async function wrapFor(pub, contentKey) {
  const eph = x25519.utils.randomPrivateKey(), iv = rand(12);
  const k = await hkdf(x25519.getSharedSecret(eph, pub), "atlas.roots.whisper.wrap.v1");
  return cat(x25519.getPublicKey(eph), iv, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aes(k, "encrypt"), contentKey)));
}
async function unwrapWith(priv, w) {
  const k = await hkdf(x25519.getSharedSecret(priv, w.slice(0, 32)), "atlas.roots.whisper.wrap.v1");
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: w.slice(32, 44) }, await aes(k, "decrypt"), w.slice(44)));
}
const WRAP = 32 + 12 + 32 + 16;

// ---------- Whisper ----------
/** A message readable by the recipient and by you (so your sent box works). Layout: v1 ‖ wrapTo ‖ wrapMe ‖ iv ‖ ciphertext. */
export async function sealMessage({ text, toPub, fromPub }) {
  const ck = rand(32), iv = rand(12);
  const body = te.encode(JSON.stringify({ t: text, at: Math.floor(Date.now() / 1000) }));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aes(ck, "encrypt"), body));
  return "0x" + hex(cat(new Uint8Array([1]), await wrapFor(toPub, ck), await wrapFor(fromPub, ck), iv, ct));
}
export async function openMessage({ data, priv }) {
  const b = unhex(data);
  if (b[0] !== 1) throw new Error("unknown message version");
  const wraps = [b.slice(1, 1 + WRAP), b.slice(1 + WRAP, 1 + 2 * WRAP)];
  let ck = null;
  for (const w of wraps) { try { ck = await unwrapWith(priv, w); break; } catch {} }
  if (!ck) throw new Error("not for this key");
  const iv = b.slice(1 + 2 * WRAP, 13 + 2 * WRAP);
  return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await aes(ck, "decrypt"), b.slice(13 + 2 * WRAP))));
}
export async function whisperKeyOf(address) {
  const k = (await notes(KIND.key, { from: address })).filter((n) => n.data.length === 66).at(-1);
  return k ? unhex(k.data) : null;
}

// ---------- Memory Sync ----------
async function gz(bytes, mode) {
  const s = new Blob([bytes]).stream().pipeThrough(mode === "c" ? new CompressionStream("gzip") : new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
/** The Memory vault is already encrypted with your password. Sync wraps it once more with your wallet key, so the chain copy needs both. */
export async function sealVault(vaultJson, vaultKeyRaw) {
  const iv = rand(12), z = await gz(te.encode(vaultJson), "c");
  const k = await hkdf(vaultKeyRaw, "atlas.roots.memory.v1");
  return "0x" + hex(cat(new Uint8Array([1]), iv, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aes(k, "encrypt"), z))));
}
export async function openVault(data, vaultKeyRaw) {
  const b = unhex(data);
  if (b[0] !== 1) throw new Error("unknown vault version");
  const k = await hkdf(vaultKeyRaw, "atlas.roots.memory.v1");
  return td.decode(await gz(new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b.slice(1, 13) }, await aes(k, "decrypt"), b.slice(13))), "d"));
}
export { toHex, pad };
