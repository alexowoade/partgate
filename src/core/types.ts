export type SupplierStatus = 'APPROVED' | 'FLAGGED' | 'SUSPENDED';

export interface SupplierRecord {
  supplierId: string;
  name: string;
  status: SupplierStatus;
  reason?: string;
}

export type BatchQuarantineStatus = 'QUARANTINED' | 'CLEARED';

export interface BatchQuarantineRecord {
  batchCode: string;
  supplierId?: string;
  status: BatchQuarantineStatus;
  reason: string;
  quarantinedAt: string;
}

export interface SerialLedgerEntry {
  serialNumber: string;
  partNumber: string;
  issueKey: string;
  receiptHash: string;
  recordedAt: string;
  supplierId?: string;
  batchCode?: string;
}

export interface PartClaim {
  issueKey: string;
  partNumber: string;
  serialNumber: string;
  supplierId: string;
  batchCode?: string;
  lotExpiryDate?: string; // ISO YYYY-MM-DD
  installerAccountId: string;
  approverAccountId?: string;
  evaluatedAt: string;
}

export type GateFailureCode =
  | 'INVALID_CLAIM_FIELDS'
  | 'DUPLICATE_SERIAL'
  | 'UNKNOWN_SUPPLIER'
  | 'FLAGGED_SUPPLIER'
  | 'QUARANTINED_BATCH'
  | 'EXPIRED_PART_LOT'
  | 'MISSING_SECOND_APPROVER'
  | 'SELF_APPROVAL_FORBIDDEN';

export interface GateFailure {
  code: GateFailureCode;
  message: string;
  meta?: Record<string, string>;
}

export interface ReceiptPayload {
  version: '1.0';
  issueKey: string;
  partNumber: string;
  serialNumber: string;
  supplierId: string;
  batchCode: string;
  lotExpiryDate?: string;
  installerAccountId: string;
  approverAccountId: string;
  evaluatedAt: string;
}

export interface VerificationReceipt {
  payload: ReceiptPayload;
  sha256: string;
}

export interface ChainedReceipt extends VerificationReceipt {
  sequenceNumber: number;
  previousReceiptHash: string;
  chainHash: string;
}

export interface ChainVerificationResult {
  valid: boolean;
  length: number;
  headChainHash: string;
  brokenAtSequence?: number;
  errors: string[];
}

export interface AuditEvidencePack {
  schemaVersion: '1.0';
  generatedAt: string;
  siteLabel?: string;
  chainVerification: ChainVerificationResult;
  receipts: ChainedReceipt[];
}

export interface GateEvaluationResult {
  allowed: boolean;
  failures: GateFailure[];
  receipt?: VerificationReceipt;
}

export interface RecallTarget {
  type: 'SUPPLIER' | 'BATCH';
  value: string;
  reason: string;
}

export interface RecallImpactedItem {
  issueKey: string;
  partNumber: string;
  serialNumber: string;
  supplierId: string;
  batchCode: string;
  state: 'CLOSED_VERIFIED' | 'OPEN_STAGED';
  severity: 'CRITICAL_FIELD_RECALL' | 'BLOCKED_PRE_INSTALL';
  receiptHash?: string;
  recordedAt?: string;
}

export interface RecallBlastRadius {
  target: RecallTarget;
  totalImpacted: number;
  closedFieldRecallsCount: number;
  openBlockedRepairsCount: number;
  impactedItems: RecallImpactedItem[];
}
