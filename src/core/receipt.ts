import { createHash, timingSafeEqual } from 'node:crypto';
import type { ReceiptPayload, VerificationReceipt } from './types';

export function canonicalizeReceiptPayload(payload: ReceiptPayload): string {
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

export function generateReceipt(payload: ReceiptPayload): VerificationReceipt {
  const canonical = canonicalizeReceiptPayload(payload);
  const sha256 = createHash('sha256').update(canonical, 'utf8').digest('hex');
  return { payload, sha256 };
}

export function verifyReceipt(receipt: VerificationReceipt): boolean {
  const expected = generateReceipt(receipt.payload).sha256;
  const a = Buffer.from(receipt.sha256, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
