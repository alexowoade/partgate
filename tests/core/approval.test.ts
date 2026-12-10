import { describe, expect, it } from 'vitest';
import {
  applyApproval,
  claimContentChanged,
  computeClaimDigest,
  isApprovalCurrent,
  stripApproval,
} from '../../src/core/approval';
import { evaluatePartGate, findLedgerEntry, type GateContext } from '../../src/core/gate';
import { generateReceipt, sameReceiptContent } from '../../src/core/receipt';
import type { PartClaim } from '../../src/core/types';
import { normalizeIssueKey, validateClaimInput } from '../../src/core/validation';

const context: GateContext = {
  suppliers: {
    'SUP-OEM-01': { supplierId: 'SUP-OEM-01', name: 'AeroOEM', status: 'APPROVED' },
  },
  serialLedger: {},
  quarantinedBatches: {},
};

const base: PartClaim = {
  issueKey: 'REP-7',
  partNumber: 'HYD-VALVE-44',
  serialNumber: 'SN-7001',
  supplierId: 'SUP-OEM-01',
  batchCode: 'BATCH-2026-Q3',
  lotExpiryDate: '2027-06-30',
  installerAccountId: 'acct-tech',
  evaluatedAt: '2026-12-09T12:00:00.000Z',
};

describe('Approval binding (STALE_APPROVAL)', () => {
  it('passes when the approval digest matches the current claim', () => {
    const approved = applyApproval(base, 'acct-qa', 'PERMISSION:TRANSITION_ISSUES');
    expect(isApprovalCurrent(approved)).toBe(true);
    expect(evaluatePartGate(approved, context).allowed).toBe(true);
  });

  it('blocks with STALE_APPROVAL when any part detail changes after sign-off', () => {
    const approved = applyApproval(base, 'acct-qa', 'TEST');
    for (const change of [
      { serialNumber: 'SN-7002' },
      { partNumber: 'HYD-VALVE-45' },
      { supplierId: 'SUP-OEM-01-B' },
      { batchCode: 'BATCH-2026-Q4' },
      { lotExpiryDate: '2028-01-01' },
      { installerAccountId: 'acct-other-tech' },
    ]) {
      const edited = { ...approved, ...change };
      const codes = evaluatePartGate(edited, context).failures.map((f) => f.code);
      expect(codes).toContain('STALE_APPROVAL');
    }
  });

  it('blocks an approver ID written without a digest (forged or legacy approval)', () => {
    const forged: PartClaim = { ...base, approverAccountId: 'acct-qa' };
    const codes = evaluatePartGate(forged, context).failures.map((f) => f.code);
    expect(codes).toEqual(['STALE_APPROVAL']);
  });

  it('binds the approver identity: swapping the approver invalidates the digest', () => {
    const approved = applyApproval(base, 'acct-qa', 'TEST');
    const swapped = { ...approved, approverAccountId: 'acct-mallory' };
    expect(isApprovalCurrent(swapped)).toBe(false);
  });

  it('treats case and whitespace differences as the same content', () => {
    const approved = applyApproval(base, 'acct-qa', 'TEST');
    const cosmetic = { ...approved, serialNumber: ' sn-7001 ', batchCode: 'batch-2026-q3' };
    expect(claimContentChanged(approved, cosmetic)).toBe(false);
    expect(computeClaimDigest(cosmetic)).toBe(approved.approvedClaimDigest);
  });

  it('stripApproval removes every approval field', () => {
    const stripped = stripApproval(applyApproval(base, 'acct-qa', 'TEST'));
    expect(stripped.approverAccountId).toBeUndefined();
    expect(stripped.approvedAt).toBeUndefined();
    expect(stripped.approvedClaimDigest).toBeUndefined();
    expect(stripped.approvalBasis).toBeUndefined();
  });

  it('rejects placeholder installers so the four-eyes check cannot be dodged', () => {
    const claim = applyApproval({ ...base, installerAccountId: 'rovo-staged-installer' }, 'acct-qa', 'TEST');
    const codes = evaluatePartGate(claim, context).failures.map((f) => f.code);
    expect(codes).toContain('INVALID_CLAIM_FIELDS');
  });
});

describe('Serial ledger matching', () => {
  const ledger = {
    'HYD-VALVE-44::SN-1': {
      serialNumber: 'SN-1',
      partNumber: 'HYD-VALVE-44',
      issueKey: 'REP-1',
      receiptHash: 'h',
      recordedAt: '2026-12-01T00:00:00.000Z',
    },
  };

  it('matches the same part number and serial', () => {
    expect(findLedgerEntry(ledger, 'hyd-valve-44', 'sn-1')?.issueKey).toBe('REP-1');
  });

  it('does not treat the same serial on a different part number as a reuse', () => {
    expect(findLedgerEntry(ledger, 'ACT-900', 'SN-1')).toBeUndefined();
  });

  it('matches pre-v4 entries that have no part number on serial alone', () => {
    const legacy = { 'SN-2': { ...ledger['HYD-VALVE-44::SN-1'], serialNumber: 'SN-2', partNumber: '' } };
    expect(findLedgerEntry(legacy, 'ANY-PART', 'SN-2')).toBeDefined();
  });
});

describe('Input validation at the trust boundary', () => {
  it('accepts label-style identifiers and normalizes case', () => {
    const res = validateClaimInput({
      partNumber: 'hyd-valve-44',
      serialNumber: 'sn/2026#01',
      supplierId: 'SUP-OEM-01',
      batchCode: '',
      lotExpiryDate: '2027-02-28',
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value.partNumber).toBe('HYD-VALVE-44');
      expect(res.value.batchCode).toBe('N/A');
    }
  });

  it('rejects injection-shaped and oversized values', () => {
    const res = validateClaimInput({
      partNumber: 'HYD"; DROP',
      serialNumber: 'X'.repeat(80),
      supplierId: '',
      lotExpiryDate: '2027-02-30',
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errors.length).toBe(4);
  });

  it('validates Jira issue keys', () => {
    expect(normalizeIssueKey(' rep-12 ')).toBe('REP-12');
    expect(normalizeIssueKey('REP-0')).toBeNull();
    expect(normalizeIssueKey('../etc')).toBeNull();
  });
});

describe('Receipt idempotency', () => {
  it('treats receipts that differ only by evaluatedAt as the same installation', () => {
    const a = generateReceipt({
      version: '1.0',
      issueKey: 'REP-7',
      partNumber: 'P',
      serialNumber: 'S',
      supplierId: 'SUP',
      batchCode: 'N/A',
      installerAccountId: 'a',
      approverAccountId: 'b',
      evaluatedAt: '2026-12-09T00:00:00.000Z',
    });
    const b = generateReceipt({ ...a.payload, evaluatedAt: '2026-12-10T00:00:00.000Z' });
    const c = generateReceipt({ ...a.payload, serialNumber: 'S2' });
    expect(sameReceiptContent(a.payload, b.payload)).toBe(true);
    expect(sameReceiptContent(a.payload, c.payload)).toBe(false);
  });
});
