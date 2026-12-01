// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @title AtlasRoots
/// @notice The private layer of ATLAS writes small notes to the chain through this contract and nothing else.
///         It has no owner, no storage, no admin and cannot hold ETH or tokens. Each call emits one event.
///         kind tells what the note is (a Shade membership, a Whisper key or message, a Memory vault);
///         to is an optional recipient (an address, left-padded); data is the payload, usually ciphertext.
contract AtlasRoots {
    event Note(address indexed from, bytes32 indexed kind, bytes32 indexed to, bytes data);

    function note(bytes32 kind, bytes32 to, bytes calldata data) external {
        emit Note(msg.sender, kind, to, data);
    }
}
