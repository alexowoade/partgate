import { computeClaimDigest } from './approval';
import { isValidIsoDate, normalizeBatchCode, normalizeCode } from './normalize';
import { generateReceipt } from './receipt';
import type {
  BatchQuarantineRecord,
  GateEvaluationResult,
  GateFailure,
  PartClaim,
  SerialLedgerEntry,
  SupplierRecord,
} from './types';

export { isValidIsoDate, normalizeBatchCode, normalizeCode } from './normalize';

export interface GateContext {
  suppliers: Record<string, SupplierRecord>;
  serialLedger: Record<string, SerialLedgerEntry>;
  quarantinedBatches?: Record<string, BatchQuarantineRecord>;
}

/** Account IDs that are placeholders rather than real Atlassian users. */
const PLACEHOLDER_ACCOUNT_IDS = new Set([
  'unknown-installer',
  'rovo-staged-installer',
  'trigger-auto-staged',
]);

/**
 * Finds a verified installation of the same physical part (part number + serial).
 * Serials are unique per part number, so the same serial on a different part number is not a reuse.
 * Ledger entries written before v4 may lack a part number; those match on serial alone.
 */
export function findLedgerEntry(
  ledger: Record<string, SerialLedgerEntry>,
  partNumber: string,
  serialNumber: string
): SerialLedgerEntry | undefined {
  const pn = normalizeCode(partNumber);
  const sn = normalizeCode(serialNumber);
  if (!sn) return undefined;
  for (const entry of Object.values(ledger)) {
    if (normalizeCode(entry.serialNumber) !== sn) continue;
    const entryPn = normalizeCode(entry.partNumber ?? '');
    if (!entryPn || !pn || entryPn === pn) return entry;
  }
  return undefined;
}

export function evaluatePartGate(
  claim: PartClaim,
  context: GateContext
): GateEvaluationResult {
  const failures: GateFailure[] = [];

  const issueKey = normalizeCode(claim.issueKey);
  const partNumber = normalizeCode(claim.partNumber);
  const serialNumber = normalizeCode(claim.serialNumber);
  const supplierId = normalizeCode(claim.supplierId);
  const batchCode = normalizeBatchCode(claim.batchCode);
  const lotExpiryDate = claim.lotExpiryDate?.trim() || undefined;
  const installerAccountId = String(claim.installerAccountId ?? '').trim();
  const approverAccountId = claim.approverAccountId?.trim() ?? '';

  if (
    !issueKey ||
    !partNumber ||
    !serialNumber ||
    !supplierId ||
    !installerAccountId ||
    PLACEHOLDER_ACCOUNT_IDS.has(installerAccountId)
  ) {
    failures.push({
      code: 'INVALID_CLAIM_FIELDS',
      message:
        'Issue key, part number, serial number, supplier ID, and an identified installer are required.',
    });
  }

  if (serialNumber) {
    const existing = findLedgerEntry(context.serialLedger, partNumber, serialNumber);
    if (existing && normalizeCode(existing.issueKey) !== issueKey) {
      failures.push({
        code: 'DUPLICATE_SERIAL',
        message: `Serial ${serialNumber} was already installed and verified on ${existing.issueKey}.`,
        meta: {
          existingIssueKey: existing.issueKey,
          existingReceiptHash: existing.receiptHash,
        },
      });
    }
  }

  if (supplierId) {
    const supplier = context.suppliers[supplierId];
    if (!supplier) {
      failures.push({
        code: 'UNKNOWN_SUPPLIER',
        message: `Supplier ${supplierId} is not registered in the approved supplier directory.`,
      });
    } else if (supplier.status !== 'APPROVED') {
      failures.push({
        code: 'FLAGGED_SUPPLIER',
        message: `Supplier ${supplier.name} (${supplierId}) is ${supplier.status}${
          supplier.reason ? `: ${supplier.reason}` : '.'
        }`,
        meta: {
          supplierStatus: supplier.status,
          supplierName: supplier.name,
        },
      });
    }
  }

  if (batchCode !== 'N/A' && context.quarantinedBatches) {
    const batchRecord = context.quarantinedBatches[batchCode];
    if (batchRecord && batchRecord.status === 'QUARANTINED') {
      failures.push({
        code: 'QUARANTINED_BATCH',
        message: `Batch ${batchCode} is under active recall quarantine: ${batchRecord.reason}`,
        meta: {
          batchCode,
          quarantinedAt: batchRecord.quarantinedAt,
        },
      });
    }
  }

  if (lotExpiryDate) {
    if (!isValidIsoDate(lotExpiryDate)) {
      failures.push({
        code: 'INVALID_CLAIM_FIELDS',
        message: `Lot expiry date "${lotExpiryDate}" must use valid YYYY-MM-DD format.`,
      });
    } else {
      const evaluationDate = claim.evaluatedAt.slice(0, 10);
      if (lotExpiryDate < evaluationDate) {
        failures.push({
          code: 'EXPIRED_PART_LOT',
          message: `Part lot expired on ${lotExpiryDate} (evaluated ${evaluationDate}). Discard and replace with in-date stock.`,
          meta: {
            lotExpiryDate,
            evaluationDate,
          },
        });
      }
    }
  }

  if (!approverAccountId) {
    failures.push({
      code: 'MISSING_SECOND_APPROVER',
      message: 'A second-person sign-off is required before this repair can close.',
    });
  } else if (installerAccountId && approverAccountId === installerAccountId) {
    failures.push({
      code: 'SELF_APPROVAL_FORBIDDEN',
      message: 'The installer cannot act as the second-person approver.',
    });
  } else if (claim.approvedClaimDigest !== computeClaimDigest(claim)) {
    failures.push({
      code: 'STALE_APPROVAL',
      message:
        'Claim details changed after the second-person sign-off. The approver must re-inspect and sign off again.',
    });
  }

  if (failures.length > 0) {
    return { allowed: false, failures };
  }

  const receipt = generateReceipt({
    version: '1.0',
    issueKey,
    partNumber,
    serialNumber,
    supplierId,
    batchCode,
    ...(lotExpiryDate ? { lotExpiryDate } : {}),
    installerAccountId,
    approverAccountId,
    evaluatedAt: claim.evaluatedAt,
  });

  return {
    allowed: true,
    failures: [],
    receipt,
  };
}
