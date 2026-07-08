/*
 * sszmodel.js — SSZ model for the unified pipeline.
 *
 * Presets are the real leanSpec container types
 * (src/lean_spec/spec/forks/lstar/containers):
 *   Checkpoint, Validator, AttestationData (nested), BlockHeader.
 *
 * Each container flows through serialize (ssz/container.py) → merkleize (crypto/merkleization.py) → proof
 * (crypto/merkleization.py). Field kinds: "fixed" (inline) and "nested" (a
 * fixed-size sub-container whose hash_tree_root becomes the leaf). The leanSpec
 * reference (crypto/merkleization.py) merkleizes with SHA-256 over 32-byte
 * chunks; this visualization uses a deterministic 4-hex rolling polynomial as a
 * stand-in.
 */
"use strict";

(function registerSszModel() {
  const { util } = P2P;

  function hashLabel(s) {
    let acc = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { acc ^= s.charCodeAt(i); acc = Math.imul(acc, 0x01000193) >>> 0; }
    return util.toHexTag(acc & 0xffff, 4);
  }
  function hashPair(l, r) { return hashLabel(l + "|" + r); }
  const ZERO_HASH = hashLabel("zero");

  // f(name, type, bytes, kind, value) — kind: "fixed" | "nested".
  const f = (name, type, bytes, kind, value) => ({ name, type, bytes, kind, value });

  const PRESETS = {
    checkpoint: {
      label: "Checkpoint (leanSpec)", group: "leanSpec 実装",
      fields: [
        f("root", "Bytes32", 32, "fixed", "0x9f"),
        f("slot", "Slot=uint64", 8, "fixed", "7"),
      ],
    },
    leanValidator: {
      label: "Validator (leanSpec)", group: "leanSpec 実装",
      fields: [
        f("attestation_public_key", "Bytes52", 52, "fixed", "0xa1"),
        f("proposal_public_key", "Bytes52", 52, "fixed", "0xb2"),
        f("index", "ValidatorIndex", 8, "fixed", "3"),
      ],
    },
    attestationData: {
      label: "AttestationData (leanSpec)", group: "leanSpec 実装",
      fields: [
        f("slot", "Slot", 8, "fixed", "7"),
        f("head", "Checkpoint", 40, "nested", "htr"),
        f("target", "Checkpoint", 40, "nested", "htr"),
        f("source", "Checkpoint", 40, "nested", "htr"),
      ],
    },
    blockHeader: {
      label: "BlockHeader (leanSpec)", group: "leanSpec 実装",
      fields: [
        f("slot", "Slot", 8, "fixed", "7"),
        f("proposer_index", "ValidatorIndex", 8, "fixed", "3"),
        f("parent_root", "Bytes32", 32, "fixed", "0x11"),
        f("state_root", "Bytes32", 32, "fixed", "0x22"),
        f("body_root", "Bytes32", 32, "fixed", "0x33"),
      ],
    },
  };

  function nextPow2(n) { let p = 1; while (p < n) p *= 2; return p; }
  function leafCount(preset) { return Math.max(1, nextPow2(preset.fields.length)); }
  function treeDepth(preset) { return Math.round(Math.log2(leafCount(preset))); }
  /** gindex of field at `position` (leaves start at 2^depth = leafCount). */
  function leafGindex(preset, position) { return leafCount(preset) + position; }

  function leafHash(field) {
    if (field.kind === "nested") return hashLabel(field.name + ":htr");
    return hashLabel(field.name + "=" + field.value);
  }

  /** Container merkleization: field roots as leaves (+ zero padding) → root g1. */
  function buildTree(preset) {
    const leaves = leafCount(preset);
    const depth = treeDepth(preset);
    const h = {};
    for (let i = 0; i < leaves; i++) {
      h[leaves + i] = i < preset.fields.length ? leafHash(preset.fields[i]) : ZERO_HASH;
    }
    for (let level = depth - 1; level >= 0; level--) {
      for (let p = 0; p < Math.pow(2, level); p++) {
        const g = Math.pow(2, level) + p;
        h[g] = hashPair(h[2 * g], h[2 * g + 1]);
      }
    }
    return { hashes: h, depth, leaves };
  }

  /** Fixed byte layout for the serialize strip (ssz/container.py). All presets are all-fixed. */
  function serializeLayout(preset) {
    let fixedBytes = 0;
    for (const field of preset.fields) fixedBytes += field.bytes;
    const segs = preset.fields.map((field) => ({ field, kind: field.kind, bytes: field.bytes }));
    return { fixedBytes, totalBytes: fixedBytes, segs };
  }

  /** Merkle proof for a leaf: sibling witnesses + recomputed nodes up to root. */
  function proofPlan(targetGindex) {
    const witnesses = [];
    const computed = [targetGindex];
    let g = targetGindex;
    while (g > 1) {
      witnesses.push(g % 2 === 0 ? g + 1 : g - 1);
      g = Math.floor(g / 2);
      computed.push(g);
    }
    return { targetGindex, witnesses, computed };
  }

  P2P.sszModel = {
    PRESETS,
    hashLabel,
    hashPair,
    ZERO_HASH,
    nextPow2,
    leafCount,
    treeDepth,
    leafGindex,
    leafHash,
    buildTree,
    serializeLayout,
    proofPlan,
  };
})();
