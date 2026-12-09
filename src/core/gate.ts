import { generateReceipt } from './receipt';
import type {
  GateEvaluationResult,
  GateFailure,
  PartClaim,
  SerialLedgerEntry,
  SupplierRecord,
} from './types';

export interface GateContext {
  suppliers: Record<string, SupplierRecord>;
  serialLedger: Record<string, SerialLedgerEntry>;
}

export function normalizeCode(value: string): string {
  return value.trim().toUpperCase();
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
