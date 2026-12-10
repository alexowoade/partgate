#!/usr/bin/env node
import fs from 'node:fs';
import crypto from 'node:crypto';

export function canonicalStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .filter((k) => value[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`)
    .join(',')}}`;
}

export function sha256Hex(input) {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/**
 * Must match canonicalizeReceiptPayload in src/core/receipt.ts byte-for-byte:
 * a fixed field whitelist, sorted keys, lotExpiryDate only when present.
 */
export function canonicalizeReceiptPayload(payload) {
  const clean = {
    version: payload.version,
    issueKey: payload.issueKey,
    partNumber: payload.partNumber,
    serialNumber: payload.serialNumber,
    supplierId: payload.supplierId,
    batchCode: payload.batchCode,
    installerAccountId: payload.installerAccountId,
    approverAccountId: payload.approverAccountId,
    evaluatedAt: payload.evaluatedAt,
  };
  if (payload.lotExpiryDate) clean.lotExpiryDate = payload.lotExpiryDate;
  return canonicalStringify(clean);
}

/** Insertion-order serialization used by receipts minted before v3. */
function legacyCanonicalizeV1(payload) {
  return JSON.stringify({
    version: payload.version,
    issueKey: payload.issueKey,
    partNumber: payload.partNumber,
    serialNumber: payload.serialNumber,
    supplierId: payload.supplierId,
    batchCode: payload.batchCode,
    installerAccountId: payload.installerAccountId,
    approverAccountId: payload.approverAccountId,
    evaluatedAt: payload.evaluatedAt,
  });
}

function payloadMatches(payload, expectedSha) {
  if (sha256Hex(canonicalizeReceiptPayload(payload)) === expectedSha) return true;
  return !payload.lotExpiryDate && sha256Hex(legacyCanonicalizeV1(payload)) === expectedSha;
}

function chainLinkHash(sequenceNumber, previousReceiptHash, payloadSha256) {
  return sha256Hex(canonicalStringify({ sequenceNumber, previousReceiptHash, payloadSha256 }));
}

/**
 * Verifies a single-receipt proof from the get-receipt-proof tool. Must match verifyReceiptProof
 * in src/core/receipt.ts.
 */
export function verifyReceiptProof(proof) {
  const errors = [];
  const r = proof?.receipt;
  if (!r?.payload) {
    return { valid: false, issueKey: '', sequenceNumber: 0, headChainHash: '', linksChecked: 0, errors: ['Proof has no receipt.'] };
  }
  if (!payloadMatches(r.payload, r.sha256)) errors.push('Receipt payload does not match its SHA-256 digest.');
  if (chainLinkHash(r.sequenceNumber, r.previousReceiptHash, r.sha256) !== r.chainHash) {
    errors.push(`Receipt chain hash for #${r.sequenceNumber} does not recompute.`);
  }
  let prevHash = r.chainHash;
  let prevSeq = r.sequenceNumber;
  for (const link of proof.subsequentLinks ?? []) {
    if (link.sequenceNumber !== prevSeq + 1) errors.push(`Sequence gap after #${prevSeq} (got #${link.sequenceNumber}).`);
    if (link.previousReceiptHash !== prevHash) errors.push(`Link #${link.sequenceNumber} does not point to the previous chain hash.`);
    if (chainLinkHash(link.sequenceNumber, link.previousReceiptHash, link.payloadSha256) !== link.chainHash) {
      errors.push(`Chain hash for #${link.sequenceNumber} does not recompute.`);
    }
    prevHash = link.chainHash;
    prevSeq = link.sequenceNumber;
  }
  if (prevHash !== proof.headChainHash) errors.push('The recomputed chain does not end at the stated head hash.');
  if (prevSeq !== proof.chainLength) errors.push(`Chain length ${proof.chainLength} does not match the last link #${prevSeq}.`);
  return {
    valid: errors.length === 0,
    issueKey: r.payload.issueKey,
    sequenceNumber: r.sequenceNumber,
    headChainHash: proof.headChainHash,
    linksChecked: (proof.subsequentLinks ?? []).length + 1,
    errors,
  };
}

export function verifyAuditPack(pack) {
  const receipts = Array.isArray(pack?.receipts) ? pack.receipts : [];
  const errors = [];
  let expectedPrevHash = 'GENESIS';

  for (let i = 0; i < receipts.length; i++) {
    const entry = receipts[i];
    const label = entry?.payload?.issueKey || entry?.issueKey || `index:${i}`;

    if (!entry?.payload || !entry?.sha256) {
      errors.push(`[${label}] Missing canonical payload or sha256 digest.`);
      continue;
    }

    if (!payloadMatches(entry.payload, entry.sha256)) {
      errors.push(
        `[${label}] Payload SHA-256 mismatch (stored ${entry.sha256}, recomputed ${sha256Hex(
          canonicalizeReceiptPayload(entry.payload)
        )}).`
      );
    }

    if (entry.chainHash !== undefined || entry.previousReceiptHash !== undefined) {
      const expectedSeq = i + 1;
      if (entry.sequenceNumber !== expectedSeq) {
        errors.push(
          `[${label}] Sequence gap (expected #${expectedSeq}, got #${entry.sequenceNumber}).`
        );
      }
      if (entry.previousReceiptHash !== expectedPrevHash) {
        errors.push(
          `[${label}] Broken hash chain link (expected prev=${expectedPrevHash}, got prev=${entry.previousReceiptHash}).`
        );
      }
      const recomputedChainHash = sha256Hex(
        canonicalStringify({
          sequenceNumber: entry.sequenceNumber,
          previousReceiptHash: entry.previousReceiptHash,
          payloadSha256: entry.sha256,
        })
      );
      if (recomputedChainHash !== entry.chainHash) {
        errors.push(
          `[${label}] Chain hash mismatch (expected ${entry.chainHash}, computed ${recomputedChainHash}).`
        );
      }
      expectedPrevHash = entry.chainHash;
    }
  }

  return {
    valid: errors.length === 0,
    receiptsChecked: receipts.length,
    headChainHash: expectedPrevHash,
    errors,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error('Usage: node scripts/verify-pack.mjs <audit-pack.json | receipt-proof.json>');
    process.exit(2);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const doc = JSON.parse(raw);

  if (doc?.kind === 'partgate-receipt-proof') {
    const result = verifyReceiptProof(doc);
    console.log(
      `PartGate offline auditor: receipt proof for ${result.issueKey} (#${result.sequenceNumber}), ${result.linksChecked} link(s) checked`
    );
    console.log(`Chain head: ${result.headChainHash}`);
    if (result.valid) {
      console.log('STATUS: VALID. The receipt is intact and committed in the chain up to the stated head.');
      console.log('Compare the chain head with the witness comment on the Jira ticket or a later audit pack.');
      process.exit(0);
    }
    console.error('STATUS: TAMPER DETECTED');
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  const result = verifyAuditPack(doc);

  console.log(`PartGate offline auditor: checked ${result.receiptsChecked} receipt(s)`);
  console.log(`Chain head: ${result.headChainHash}`);

  if (result.valid) {
    console.log('STATUS: VALID. Every SHA-256 payload digest and chain link verified.');
    process.exit(0);
  } else {
    console.error('STATUS: TAMPER DETECTED');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
}
