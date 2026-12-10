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
  generatedAt: string = new Date().toISOString()
): AuditEvidencePack {
  return {
    schemaVersion: '1.0',
    generatedAt,
    siteLabel,
    chainVerification: verifyReceiptChain(chain),
    receipts: chain,
  };
}
