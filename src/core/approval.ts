import { normalizeBatchCode, normalizeCode } from './normalize';
import { canonicalStringify, sha256Hex } from './receipt';
import type { PartClaim } from './types';

/**
 * Fields that define *what* was installed and by whom. A second-person approval is only
 * valid for the exact values below; changing any of them requires a fresh sign-off.
 */
function contentFingerprint(claim: PartClaim): Record<string, string> {
  const fp: Record<string, string> = {
    issueKey: normalizeCode(claim.issueKey),
    partNumber: normalizeCode(claim.partNumber),
    serialNumber: normalizeCode(claim.serialNumber),
    supplierId: normalizeCode(claim.supplierId),
    batchCode: normalizeBatchCode(claim.batchCode),
    installerAccountId: String(claim.installerAccountId ?? '').trim(),
  };
  const expiry = claim.lotExpiryDate?.trim();
  if (expiry) fp.lotExpiryDate = expiry;
  return fp;
}

/** SHA-256 binding the claim content to the approver identity. */
export function computeClaimDigest(claim: PartClaim): string {
  return sha256Hex(
    canonicalStringify({
      ...contentFingerprint(claim),
      approverAccountId: String(claim.approverAccountId ?? '').trim(),
    })
  );
}

/** True when two claims differ in any field covered by the approval. */
export function claimContentChanged(a: PartClaim, b: PartClaim): boolean {
  return canonicalStringify(contentFingerprint(a)) !== canonicalStringify(contentFingerprint(b));
}

/** Removes every approval field from a claim. */
export function stripApproval(claim: PartClaim): PartClaim {
  const {
    approverAccountId: _approver,
    approvedAt: _at,
    approvedClaimDigest: _digest,
    approvalBasis: _basis,
    ...rest
  } = claim;
  return rest;
}

/** Records a second-person approval bound to the claim's current content. */
export function applyApproval(
  claim: PartClaim,
  approverAccountId: string,
  approvalBasis: string,
  approvedAt: string = new Date().toISOString()
): PartClaim {
  const approved: PartClaim = {
    ...stripApproval(claim),
    approverAccountId: approverAccountId.trim(),
    approvedAt,
    approvalBasis,
  };
  approved.approvedClaimDigest = computeClaimDigest(approved);
  return approved;
}

/** True when the stored approval still matches the claim content it was given for. */
export function isApprovalCurrent(claim: PartClaim): boolean {
  if (!claim.approverAccountId?.trim()) return false;
  if (!claim.approvedClaimDigest) return false;
  return claim.approvedClaimDigest === computeClaimDigest(claim);
}
