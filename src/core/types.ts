export type SupplierStatus = 'APPROVED' | 'FLAGGED' | 'SUSPENDED';

export interface SupplierRecord {
  supplierId: string;
  name: string;
  status: SupplierStatus;
  reason?: string;
}

export interface SerialLedgerEntry {
  serialNumber: string;
  partNumber: string;
  issueKey: string;
  receiptHash: string;
  recordedAt: string;
}

export interface PartClaim {
  issueKey: string;
  partNumber: string;
  serialNumber: string;
  supplierId: string;
  batchCode?: string;
  installerAccountId: string;
  approverAccountId?: string;
  evaluatedAt: string;
}

export type GateFailureCode =
  | 'INVALID_CLAIM_FIELDS'
  | 'DUPLICATE_SERIAL'
  | 'UNKNOWN_SUPPLIER'
  | 'FLAGGED_SUPPLIER'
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
  installerAccountId: string;
  approverAccountId: string;
  evaluatedAt: string;
}

export interface VerificationReceipt {
  payload: ReceiptPayload;
  sha256: string;
}

export interface GateEvaluationResult {
  allowed: boolean;
  failures: GateFailure[];
  receipt?: VerificationReceipt;
}
