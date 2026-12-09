import { generateReceipt } from './receipt';
import type {
  BatchQuarantineRecord,
  GateEvaluationResult,
  GateFailure,
  PartClaim,
  SerialLedgerEntry,
  SupplierRecord,
} from './types';

export interface GateContext {
  suppliers: Record<string, SupplierRecord>;
  serialLedger: Record<string, SerialLedgerEntry>;
  quarantinedBatches?: Record<string, BatchQuarantineRecord>;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
}

function isValidIsoDate(dateStr: string): boolean {
  if (!ISO_DATE_RE.test(dateStr)) return false;
  const parsed = new Date(`${dateStr}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateStr;
}

export function evaluatePartGate(
  claim: PartClaim,
  context: GateContext
): GateEvaluationResult {
  const failures: GateFailure[] = [];

  const issueKey = claim.issueKey.trim().toUpperCase();
  const partNumber = normalizeCode(claim.partNumber);
  const serialNumber = normalizeCode(claim.serialNumber);
  const supplierId = normalizeCode(claim.supplierId);
  const batchCode = normalizeCode(claim.batchCode ?? 'N/A');
  const lotExpiryDate = claim.lotExpiryDate?.trim() || undefined;
  const installerAccountId = claim.installerAccountId.trim();
  const approverAccountId = claim.approverAccountId?.trim() ?? '';

  if (!issueKey || !partNumber || !serialNumber || !supplierId || !installerAccountId) {
    failures.push({
      code: 'INVALID_CLAIM_FIELDS',
      message: 'Issue key, part number, serial number, supplier ID, and installer are required.',
    });
  }

  if (serialNumber) {
    const existing = context.serialLedger[serialNumber];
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

  if (batchCode && batchCode !== 'N/A' && context.quarantinedBatches) {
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
