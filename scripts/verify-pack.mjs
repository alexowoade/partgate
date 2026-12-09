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

    const recomputedPayloadHash = sha256Hex(canonicalStringify(entry.payload));
    if (recomputedPayloadHash !== entry.sha256) {
      errors.push(
        `[${label}] Payload SHA-256 mismatch (expected ${entry.sha256}, computed ${recomputedPayloadHash}).`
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
    console.error('Usage: node scripts/verify-pack.mjs <partgate-audit-pack.json>');
    process.exit(2);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const pack = JSON.parse(raw);
  const result = verifyAuditPack(pack);

  console.log(`PartGate Offline Auditor — Checked ${result.receiptsChecked} receipt(s)`);
  console.log(`Chain Head: ${result.headChainHash}`);

  if (result.valid) {
    console.log('STATUS: VALID — All SHA-256 payloads and chain links verified.');
    process.exit(0);
  } else {
    console.error('STATUS: TAMPER DETECTED');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
}
