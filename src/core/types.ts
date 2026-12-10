import type { ReceiptSignature, SitePublicKeyInfo } from './signing';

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
  /** ISO timestamp of the second-person sign-off. */
  approvedAt?: string;
  /** SHA-256 of the exact claim content the approver signed. Any later edit invalidates the approval. */
  approvedClaimDigest?: string;
  /** How the approver was authorized, e.g. GROUP:qa-inspectors or PERMISSION:TRANSITION_ISSUES. */
  approvalBasis?: string;
  evaluatedAt: string;
}

export interface AppSettings {
  /** When set, only members of this Jira group may sign off as second-person approver. */
  approverGroupName?: string;
  /** When non-empty, the zero-click trigger only auto-stages and warns in these projects. */
  monitoredProjectKeys?: string[];
  /**
   * Projects whose verified receipts may be published to Teamwork Graph. Published documents are
   * visible to everyone on the site, so this is opt-in and must be acknowledged by a Jira admin.
   */
  graphPublishProjectKeys?: string[];
  graphPublishAcknowledgedBy?: string;
  graphPublishAcknowledgedAt?: string;
}

export interface RecallTicketRecord {
  issueKey: string;
  sourceIssueKey: string;
  targetType: 'SUPPLIER' | 'BATCH';
  targetValue: string;
  createdAt: string;
  createdByAccountId: string;
}

export type GateFailureCode =
  | 'NO_CLAIM_LOGGED'
  | 'INVALID_CLAIM_FIELDS'
  | 'DUPLICATE_SERIAL'
  | 'UNKNOWN_SUPPLIER'
  | 'FLAGGED_SUPPLIER'
  | 'QUARANTINED_BATCH'
  | 'EXPIRED_PART_LOT'
  | 'MISSING_SECOND_APPROVER'
  | 'SELF_APPROVAL_FORBIDDEN'
  | 'STALE_APPROVAL';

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
  signature?: ReceiptSignature;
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
  signer?: SitePublicKeyInfo;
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
