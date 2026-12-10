import type { SitePublicKeyInfo } from './signing';
import { createHash, timingSafeEqual } from 'node:crypto';
import type {
  AuditEvidencePack,
  ChainedReceipt,
  ChainVerificationResult,
  ReceiptPayload,
  VerificationReceipt,
} from './types';

export const GENESIS_HASH = 'GENESIS';

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`)
    .join(',')}}`;
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function safeHashEquals(aHex: string, bHex: string): boolean {
  const a = Buffer.from(aHex, 'utf8');
  const b = Buffer.from(bHex, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Legacy insertion-order serialization kept strictly for verifying pre-v3 receipts stored in KVS.
 */
function legacyCanonicalizeV1(payload: ReceiptPayload): string {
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

/**
 * Sorted-key canonical JSON matching scripts/verify-pack.mjs byte-for-byte.
 */
export function canonicalizeReceiptPayload(payload: ReceiptPayload): string {
  const clean: Record<string, string> = {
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
  if (payload.lotExpiryDate) {
    clean.lotExpiryDate = payload.lotExpiryDate;
  }
  return canonicalStringify(clean);
}

export function generateReceipt(payload: ReceiptPayload): VerificationReceipt {
  const canonical = canonicalizeReceiptPayload(payload);
  const sha256 = sha256Hex(canonical);
  return { payload, sha256 };
}

/**
 * True when two receipt payloads attest to the same installation (all fields except evaluatedAt).
 * Used to make repeated close attempts idempotent instead of minting a new receipt each time.
 */
export function sameReceiptContent(a: ReceiptPayload, b: ReceiptPayload): boolean {
  const strip = (p: ReceiptPayload) =>
    canonicalizeReceiptPayload({ ...p, evaluatedAt: '' });
  return strip(a) === strip(b);
}

export function verifyReceipt(receipt: VerificationReceipt): boolean {
  if (!receipt?.payload || typeof receipt.sha256 !== 'string') return false;
  const expected = generateReceipt(receipt.payload).sha256;
  if (safeHashEquals(receipt.sha256, expected)) {
    return true;
  }
  if (!receipt.payload.lotExpiryDate) {
    const legacyExpected = sha256Hex(legacyCanonicalizeV1(receipt.payload));
    return safeHashEquals(receipt.sha256, legacyExpected);
  }
  return false;
}

export function computeChainLinkHash(
  sequenceNumber: number,
  previousReceiptHash: string,
  payloadSha256: string
): string {
  return sha256Hex(
    canonicalStringify({
      sequenceNumber,
      previousReceiptHash,
      payloadSha256,
    })
  );
}

export function appendToReceiptChain(
  existingChain: ChainedReceipt[],
  receipt: VerificationReceipt
): { chain: ChainedReceipt[]; entry: ChainedReceipt; appended: boolean } {
  const duplicate = existingChain.find(
    (item) =>
      item.payload.issueKey === receipt.payload.issueKey &&
      item.sha256 === receipt.sha256
  );
  if (duplicate) {
    return { chain: [...existingChain], entry: duplicate, appended: false };
  }

  const last = existingChain[existingChain.length - 1];
  const sequenceNumber = existingChain.length + 1;
  const previousReceiptHash = last ? last.chainHash : GENESIS_HASH;
  const chainHash = computeChainLinkHash(
    sequenceNumber,
    previousReceiptHash,
    receipt.sha256
  );

  const entry: ChainedReceipt = {
    payload: receipt.payload,
    sha256: receipt.sha256,
    sequenceNumber,
    previousReceiptHash,
    chainHash,
  };

  return {
    chain: [...existingChain, entry],
    entry,
    appended: true,
  };
}

export function verifyReceiptChain(chain: ChainedReceipt[]): ChainVerificationResult {
  const errors: string[] = [];
  let expectedPrevHash = GENESIS_HASH;
  let brokenAtSequence: number | undefined;

  for (let i = 0; i < chain.length; i++) {
    const entry = chain[i];
    const expectedSeq = i + 1;
    const label = entry?.payload?.issueKey ?? `index:${i}`;

    const markBroken = (msg: string) => {
      if (brokenAtSequence === undefined) {
        brokenAtSequence = expectedSeq;
      }
      errors.push(`[#${expectedSeq} ${label}] ${msg}`);
    };

    if (!verifyReceipt(entry)) {
      markBroken('Payload SHA-256 digest does not match canonical receipt payload.');
    }
    if (entry.sequenceNumber !== expectedSeq) {
      markBroken(`Sequence mismatch (expected #${expectedSeq}, got #${entry.sequenceNumber}).`);
    }
    if (entry.previousReceiptHash !== expectedPrevHash) {
      markBroken(
        `Broken chain link (expected prev ${expectedPrevHash.slice(0, 12)}, got ${String(entry.previousReceiptHash).slice(0, 12)}).`
      );
    }

    const expectedChainHash = computeChainLinkHash(
      entry.sequenceNumber,
      entry.previousReceiptHash,
      entry.sha256
    );
    if (!safeHashEquals(entry.chainHash ?? '', expectedChainHash)) {
      markBroken('Chain link hash mismatch.');
    }

    expectedPrevHash = entry.chainHash;
  }

  return {
    valid: errors.length === 0,
    length: chain.length,
    headChainHash: chain.length > 0 ? chain[chain.length - 1].chainHash : GENESIS_HASH,
    brokenAtSequence,
    errors,
  };
}

export function buildAuditEvidencePack(
  chain: ChainedReceipt[],
  siteLabel?: string,
  generatedAt: string = new Date().toISOString(),
  signer?: SitePublicKeyInfo
): AuditEvidencePack {
  return {
    schemaVersion: '1.0',
    generatedAt,
    siteLabel,
    ...(signer ? { signer } : {}),
    chainVerification: verifyReceiptChain(chain),
    receipts: chain,
  };
}

/**
 * A portable proof that one repair receipt is committed in the hash chain, without revealing any
 * other repair's details. It carries the full receipt plus only the hash links after it, so a third
 * party (an airline, OEM, or auditor) can recompute every link up to the chain head offline.
 */
export interface ReceiptProofLink {
  sequenceNumber: number;
  previousReceiptHash: string;
  payloadSha256: string;
  chainHash: string;
}

export interface ReceiptProof {
  kind: 'partgate-receipt-proof';
  schemaVersion: '1.0';
  generatedAt: string;
  siteLabel?: string;
  signer?: SitePublicKeyInfo;
  receipt: ChainedReceipt;
  subsequentLinks: ReceiptProofLink[];
  headChainHash: string;
  chainLength: number;
}

export interface ReceiptProofVerification {
  valid: boolean;
  issueKey: string;
  sequenceNumber: number;
  headChainHash: string;
  linksChecked: number;
  errors: string[];
}

export function buildReceiptProof(
  chain: ChainedReceipt[],
  issueKey: string,
  siteLabel?: string,
  generatedAt: string = new Date().toISOString(),
  signer?: SitePublicKeyInfo
): ReceiptProof | null {
  const key = issueKey.trim().toUpperCase();
  // The latest receipt for the issue is the one that matters for a re-closed repair.
  const receipt = [...chain].reverse().find((r) => r.payload.issueKey === key);
  if (!receipt) return null;
  const subsequentLinks = chain
    .filter((r) => r.sequenceNumber > receipt.sequenceNumber)
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
    .map((r) => ({
      sequenceNumber: r.sequenceNumber,
      previousReceiptHash: r.previousReceiptHash,
      payloadSha256: r.sha256,
      chainHash: r.chainHash,
    }));
  const head = chain.length > 0 ? chain[chain.length - 1].chainHash : GENESIS_HASH;
  return {
    kind: 'partgate-receipt-proof',
    schemaVersion: '1.0',
    generatedAt,
    siteLabel,
    ...(signer ? { signer } : {}),
    receipt,
    subsequentLinks,
    headChainHash: head,
    chainLength: chain.length,
  };
}

/** Mirrors verifyReceiptProof in scripts/verify-pack.mjs. */
export function verifyReceiptProof(proof: ReceiptProof): ReceiptProofVerification {
  const errors: string[] = [];
  const r = proof?.receipt;
  if (!r?.payload) {
    return { valid: false, issueKey: '', sequenceNumber: 0, headChainHash: '', linksChecked: 0, errors: ['Proof has no receipt.'] };
  }

  if (!verifyReceipt(r)) errors.push('Receipt payload does not match its SHA-256 digest.');
  if (computeChainLinkHash(r.sequenceNumber, r.previousReceiptHash, r.sha256) !== r.chainHash) {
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
    if (computeChainLinkHash(link.sequenceNumber, link.previousReceiptHash, link.payloadSha256) !== link.chainHash) {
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
