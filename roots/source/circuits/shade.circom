pragma circom 2.1.6;
include "../node_modules/circomlib/circuits/poseidon.circom";
include "../node_modules/circomlib/circuits/mux1.circom";

// ATLAS Shade: prove you are one of the registered members of a holder group without saying which one.
// A member's leaf is Poseidon(secret). The proof shows the leaf is in the tree with the public root,
// and outputs nullifier = Poseidon(secret, scope), so one member can speak once per scope without being linked.
template Shade(DEPTH) {
    signal input secret;
    signal input pathElements[DEPTH];
    signal input pathIndices[DEPTH];
    signal input scope;      // public
    signal input message;    // public: hash of what is being said
    signal output root;
    signal output nullifier;

    component leaf = Poseidon(1);
    leaf.inputs[0] <== secret;

    component h[DEPTH];
    component mx[DEPTH][2];
    signal cur[DEPTH + 1];
    cur[0] <== leaf.out;
    for (var i = 0; i < DEPTH; i++) {
        pathIndices[i] * (pathIndices[i] - 1) === 0;
        mx[i][0] = Mux1(); mx[i][0].c[0] <== cur[i]; mx[i][0].c[1] <== pathElements[i]; mx[i][0].s <== pathIndices[i];
        mx[i][1] = Mux1(); mx[i][1].c[0] <== pathElements[i]; mx[i][1].c[1] <== cur[i]; mx[i][1].s <== pathIndices[i];
        h[i] = Poseidon(2);
        h[i].inputs[0] <== mx[i][0].out;
        h[i].inputs[1] <== mx[i][1].out;
        cur[i + 1] <== h[i].out;
    }
    root <== cur[DEPTH];

    component nf = Poseidon(2);
    nf.inputs[0] <== secret;
    nf.inputs[1] <== scope;
    nullifier <== nf.out;

    signal msq;
    msq <== message * message; // binds message to the proof
}
component main {public [scope, message]} = Shade(16);
