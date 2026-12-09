import { normalizeCode } from './gate';
import type {
  PartClaim,
  RecallBlastRadius,
  RecallImpactedItem,
  RecallTarget,
  SerialLedgerEntry,
} from './types';

/**
 * Deterministically computes fleet-wide recall exposure across both:
 * 1. CLOSED_VERIFIED parts already in service (Serial Ledger) -> CRITICAL_FIELD_RECALL
 * 2. OPEN_STAGED repairs not yet closed (Active Claims) -> BLOCKED_PRE_INSTALL
 */
export function computeRecallBlastRadius(
  target: RecallTarget,
  claims: PartClaim[],
  serialLedger: Record<string, SerialLedgerEntry>
): RecallBlastRadius {
  const normalizedValue = normalizeCode(target.value);
  const claimByIssue = new Map<string, PartClaim>();

  for (const claim of claims) {
    claimByIssue.set(normalizeCode(claim.issueKey), claim);
  }

  const impactedByIssue = new Map<string, RecallImpactedItem>();

  // 1. Scan verified closed installations first (highest severity: already deployed in the field)
  for (const entry of Object.values(serialLedger)) {
    const issueKey = normalizeCode(entry.issueKey);
    const linkedClaim = claimByIssue.get(issueKey);
    const supplierId = normalizeCode(entry.supplierId ?? linkedClaim?.supplierId ?? '');
    const batchCode = normalizeCode(entry.batchCode ?? linkedClaim?.batchCode ?? 'N/A');

    const matches =
      target.type === 'SUPPLIER'
        ? supplierId === normalizedValue
        : batchCode === normalizedValue;

    if (!matches) continue;

    impactedByIssue.set(issueKey, {
      issueKey,
      partNumber: normalizeCode(entry.partNumber),
      serialNumber: normalizeCode(entry.serialNumber),
      supplierId: supplierId || 'UNKNOWN',
      batchCode: batchCode || 'N/A',
      state: 'CLOSED_VERIFIED',
      severity: 'CRITICAL_FIELD_RECALL',
      receiptHash: entry.receiptHash,
      recordedAt: entry.recordedAt,
    });
  }

  // 2. Scan open staged repairs not already closed in the ledger
  for (const claim of claims) {
    const issueKey = normalizeCode(claim.issueKey);
    if (impactedByIssue.has(issueKey)) continue;

    const supplierId = normalizeCode(claim.supplierId);
    const batchCode = normalizeCode(claim.batchCode ?? 'N/A');

    const matches =
      target.type === 'SUPPLIER'
        ? supplierId === normalizedValue
        : batchCode === normalizedValue;

    if (!matches) continue;

    impactedByIssue.set(issueKey, {
      issueKey,
      partNumber: normalizeCode(claim.partNumber),
      serialNumber: normalizeCode(claim.serialNumber),
      supplierId,
      batchCode,
      state: 'OPEN_STAGED',
      severity: 'BLOCKED_PRE_INSTALL',
    });
  }

  const impactedItems = Array.from(impactedByIssue.values()).sort((a, b) => {
    if (a.state !== b.state) {
      return a.state === 'CLOSED_VERIFIED' ? -1 : 1;
    }
    return a.issueKey.localeCompare(b.issueKey);
  });

  const closedFieldRecallsCount = impactedItems.filter(
    (item) => item.state === 'CLOSED_VERIFIED'
  ).length;
  const openBlockedRepairsCount = impactedItems.length - closedFieldRecallsCount;

  return {
    target: { ...target, value: normalizedValue },
    totalImpacted: impactedItems.length,
    closedFieldRecallsCount,
    openBlockedRepairsCount,
    impactedItems,
  };
}
