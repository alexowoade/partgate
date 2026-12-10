#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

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

export function computeKeyId(publicKeyPem) {
  const der = crypto.createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  const digest = crypto.createHash('sha256').update(der).digest('hex');
  return `ed25519:${digest.slice(0, 16)}`;
}

export function canonicalSignatureInput(entry) {
  return [
    'partgate:ed25519:v1',
    String(entry.sequenceNumber),
    entry.previousReceiptHash,
    entry.sha256,
    entry.chainHash,
  ].join('|');
}

export function verifyEntrySignature(entry, publicKeyPem) {
  if (!entry?.signature) {
    return { valid: false, reason: 'MISSING_SIGNATURE' };
  }
  if (entry.signature.algorithm !== 'Ed25519') {
    return { valid: false, reason: `UNSUPPORTED_ALGORITHM:${entry.signature.algorithm}` };
  }
  try {
    const pinnedKeyId = computeKeyId(publicKeyPem);
    if (entry.signature.keyId !== pinnedKeyId) {
      return {
        valid: false,
        reason: `KEY_ID_MISMATCH: expected ${pinnedKeyId}, got ${entry.signature.keyId}`,
      };
    }
    const ok = crypto.verify(
      null,
      Buffer.from(canonicalSignatureInput(entry), 'utf8'),
      crypto.createPublicKey(publicKeyPem),
      Buffer.from(entry.signature.value, 'base64')
    );
    return ok ? { valid: true } : { valid: false, reason: 'INVALID_ED25519_SIGNATURE' };
  } catch (err) {
    return {
      valid: false,
      reason: `SIGNATURE_VERIFY_ERROR:${err instanceof Error ? err.message : String(err)}`,
    };
  }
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
 * in src/core/receipt.ts, plus optional Ed25519 signature verification.
 */
export function verifyReceiptProof(proof, options = {}) {
  const errors = [];
  const r = proof?.receipt;
  if (!r?.payload) {
    return {
      valid: false,
      issueKey: '',
      sequenceNumber: 0,
      headChainHash: '',
      linksChecked: 0,
      signatureStatus: 'NONE',
      errors: ['Proof has no receipt.'],
    };
  }
  if (!payloadMatches(r.payload, r.sha256)) {
    errors.push('Receipt payload does not match its SHA-256 digest.');
  }
  if (chainLinkHash(r.sequenceNumber, r.previousReceiptHash, r.sha256) !== r.chainHash) {
    errors.push(`Receipt chain hash for #${r.sequenceNumber} does not recompute.`);
  }
  let prevHash = r.chainHash;
  let prevSeq = r.sequenceNumber;
  for (const link of proof.subsequentLinks ?? []) {
    if (link.sequenceNumber !== prevSeq + 1) {
      errors.push(`Sequence gap after #${prevSeq} (got #${link.sequenceNumber}).`);
    }
    if (link.previousReceiptHash !== prevHash) {
      errors.push(`Link #${link.sequenceNumber} does not point to the previous chain hash.`);
    }
    if (chainLinkHash(link.sequenceNumber, link.previousReceiptHash, link.payloadSha256) !== link.chainHash) {
      errors.push(`Chain hash for #${link.sequenceNumber} does not recompute.`);
    }
    prevHash = link.chainHash;
    prevSeq = link.sequenceNumber;
  }
  if (prevHash !== proof.headChainHash) {
    errors.push('The recomputed chain does not end at the stated head hash.');
  }
  if (prevSeq !== proof.chainLength) {
    errors.push(`Chain length ${proof.chainLength} does not match the last link #${prevSeq}.`);
  }

  let signatureStatus = 'UNSIGNED';
  const pinnedPem = options.publicKeyPem;
  const embeddedPem = proof?.signer?.publicKeyPem;
  if (pinnedPem) {
    const check = verifyEntrySignature(r, pinnedPem);
    if (!check.valid) {
      signatureStatus = 'INVALID';
      errors.push(`Pinned Ed25519 signature check failed: ${check.reason}`);
    } else {
      signatureStatus = 'VERIFIED_PINNED';
    }
  } else if (r.signature && embeddedPem) {
    const check = verifyEntrySignature(r, embeddedPem);
    if (!check.valid) {
      signatureStatus = 'INVALID';
      errors.push(`Embedded Ed25519 signature check failed: ${check.reason}`);
    } else {
      signatureStatus = 'VERIFIED_EMBEDDED';
    }
  } else if (r.signature) {
    signatureStatus = 'UNVERIFIED_NO_KEY';
  }

  return {
    valid: errors.length === 0,
    issueKey: r.payload.issueKey,
    sequenceNumber: r.sequenceNumber,
    headChainHash: proof.headChainHash,
    linksChecked: (proof.subsequentLinks ?? []).length + 1,
    signatureStatus,
    errors,
  };
}

export function verifyAuditPack(pack, options = {}) {
  const receipts = Array.isArray(pack?.receipts) ? pack.receipts : [];
  const errors = [];
  let expectedPrevHash = 'GENESIS';
  let signedVerified = 0;

  const pinnedPem = options.publicKeyPem;
  const embeddedPem = pack?.signer?.publicKeyPem;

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

    if (pinnedPem) {
      const check = verifyEntrySignature(entry, pinnedPem);
      if (!check.valid) {
        errors.push(`[${label}] Pinned Ed25519 signature check failed: ${check.reason}`);
      } else {
        signedVerified++;
      }
    } else if (entry.signature && embeddedPem) {
      const check = verifyEntrySignature(entry, embeddedPem);
      if (!check.valid) {
        errors.push(`[${label}] Embedded Ed25519 signature check failed: ${check.reason}`);
      } else {
        signedVerified++;
      }
    }
  }

  let signatureStatus = 'UNSIGNED';
  if (pinnedPem) {
    signatureStatus = errors.some((e) => e.includes('signature check failed'))
      ? 'INVALID'
      : receipts.length > 0
      ? 'VERIFIED_PINNED'
      : 'EMPTY';
  } else if (signedVerified > 0) {
    signatureStatus = errors.some((e) => e.includes('signature check failed'))
      ? 'INVALID'
      : 'VERIFIED_EMBEDDED';
  }

  return {
    valid: errors.length === 0,
    receiptsChecked: receipts.length,
    signaturesVerified: signedVerified,
    signatureStatus,
    headChainHash: expectedPrevHash,
    errors,
  };
}

function parseCliArgs(argv) {
  let filePath = null;
  let publicKeyPath = process.env.PARTGATE_PUBLIC_KEY || null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--public-key' || arg === '-k') {
      publicKeyPath = argv[++i] || null;
    } else if (arg.startsWith('--public-key=')) {
      publicKeyPath = arg.slice('--public-key='.length);
    } else if (!filePath) {
      filePath = arg;
    }
  }
  return { filePath, publicKeyPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { filePath, publicKeyPath } = parseCliArgs(process.argv.slice(2));
  if (!filePath) {
    console.error(
      'Usage: node scripts/verify-pack.mjs <audit-pack.json | receipt-proof.json> [--public-key <shop.pem>]'
    );
    process.exit(2);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const doc = JSON.parse(raw);
  const publicKeyPem = publicKeyPath ? fs.readFileSync(publicKeyPath, 'utf8') : undefined;

  if (doc?.kind === 'partgate-receipt-proof') {
    const result = verifyReceiptProof(doc, { publicKeyPem });
    console.log(
      `PartGate offline auditor: receipt proof for ${result.issueKey} (#${result.sequenceNumber}), ${result.linksChecked} link(s) checked`
    );
    console.log(`Chain head: ${result.headChainHash}`);
    console.log(`Signature:  ${result.signatureStatus}`);
    if (result.valid) {
      if (result.signatureStatus === 'VERIFIED_PINNED') {
        console.log('STATUS: VALID. SHA-256 chain and pinned Ed25519 site signature verified.');
      } else if (result.signatureStatus === 'VERIFIED_EMBEDDED') {
        console.log('STATUS: VALID. SHA-256 chain and embedded Ed25519 signature verified.');
        console.log('Note: Pass --public-key <shop.pem> to verify against an out-of-band pinned shop key.');
      } else {
        console.log('STATUS: VALID. The receipt is intact and committed in the chain up to the stated head.');
        console.log('Compare the chain head with the witness comment on the Jira ticket or pass --public-key <shop.pem>.');
      }
      process.exit(0);
    }
    console.error('STATUS: TAMPER DETECTED');
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exit(1);
  }

  const result = verifyAuditPack(doc, { publicKeyPem });

  console.log(`PartGate offline auditor: checked ${result.receiptsChecked} receipt(s)`);
  console.log(`Chain head: ${result.headChainHash}`);
  console.log(`Signature:  ${result.signatureStatus}`);

  if (result.valid) {
    if (result.signatureStatus === 'VERIFIED_PINNED') {
      console.log('STATUS: VALID. Every SHA-256 digest, hash link, and pinned Ed25519 signature verified.');
    } else if (result.signatureStatus === 'VERIFIED_EMBEDDED') {
      console.log('STATUS: VALID. Every SHA-256 digest, hash link, and embedded Ed25519 signature verified.');
      console.log('Note: Pass --public-key <shop.pem> to verify against an out-of-band pinned shop key.');
    } else {
      console.log('STATUS: VALID. Every SHA-256 payload digest and chain link verified.');
    }
    process.exit(0);
  } else {
    console.error('STATUS: TAMPER DETECTED');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
}
