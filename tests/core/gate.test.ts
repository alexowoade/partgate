import { describe, expect, it } from 'vitest';
import { applyApproval } from '../../src/core/approval';
import { evaluatePartGate, type GateContext } from '../../src/core/gate';
import { verifyReceipt } from '../../src/core/receipt';
import type { PartClaim } from '../../src/core/types';

const baseContext: GateContext = {
  suppliers: {
    'SUP-OEM-01': {
      supplierId: 'SUP-OEM-01',
      name: 'Apex OEM Hydraulics',
      status: 'APPROVED',
    },
    'SUP-BAD-99': {
      supplierId: 'SUP-BAD-99',
      name: 'GreyMarket Parts Co',
      status: 'FLAGGED',
      reason: 'Counterfeit batch reported on 2026-11-18',
    },
  },
  serialLedger: {
    'SN-USED-001': {
      serialNumber: 'SN-USED-001',
      partNumber: 'HYD-VALVE-44',
      issueKey: 'REP-14',
      receiptHash: 'abc123',
      recordedAt: '2026-12-01T10:00:00.000Z',
    },
  },
};

const validClaim: PartClaim = {
  issueKey: 'REP-42',
  partNumber: 'hyd-valve-44',
  serialNumber: ' sn-fresh-777 ',
  supplierId: 'sup-oem-01',
  batchCode: 'b-2026-q4',
  installerAccountId: 'acct-tech-1',
  approverAccountId: 'acct-lead-2',
  evaluatedAt: '2026-12-08T17:00:00.000Z',
};

/** Binds the approval to the claim's content, as the sign-off resolver does. */
const signed = (claim: PartClaim): PartClaim =>
  applyApproval(claim, claim.approverAccountId ?? '', 'TEST', '2026-12-08T16:00:00.000Z');

describe('PartGate deterministic core', () => {
  it('allows a valid claim and produces a verifiable SHA-256 receipt', () => {
    const result = evaluatePartGate(signed(validClaim), baseContext);

    expect(result.allowed).toBe(true);
    expect(result.failures).toHaveLength(0);
    expect(result.receipt).toBeDefined();
    expect(result.receipt!.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyReceipt(result.receipt!)).toBe(true);
  });

  it('detects tampering on a receipt payload', () => {
    const result = evaluatePartGate(signed(validClaim), baseContext);
    const tampered = {
      ...result.receipt!,
      payload: { ...result.receipt!.payload, serialNumber: 'SN-FAKE-999' },
    };

    expect(verifyReceipt(tampered)).toBe(false);
  });

  it('blocks a duplicate serial used on another Jira issue', () => {
    const result = evaluatePartGate(
      { ...validClaim, serialNumber: 'sn-used-001' },
      baseContext
    );

    expect(result.allowed).toBe(false);
    expect(result.failures.map((f) => f.code)).toContain('DUPLICATE_SERIAL');
    expect(result.failures[0].meta?.existingIssueKey).toBe('REP-14');
  });

  it('is idempotent when re-checking a serial already recorded on the same issue', () => {
    const result = evaluatePartGate(
      signed({ ...validClaim, issueKey: 'REP-14', serialNumber: 'SN-USED-001' }),
      baseContext
    );

    expect(result.allowed).toBe(true);
  });

  it('blocks a flagged supplier', () => {
    const result = evaluatePartGate(
      { ...validClaim, supplierId: 'SUP-BAD-99' },
      baseContext
    );

    expect(result.allowed).toBe(false);
    expect(result.failures.map((f) => f.code)).toContain('FLAGGED_SUPPLIER');
  });

  it('blocks when second-person sign-off is missing', () => {
    const result = evaluatePartGate(
      { ...validClaim, approverAccountId: undefined },
      baseContext
    );

    expect(result.allowed).toBe(false);
    expect(result.failures.map((f) => f.code)).toContain('MISSING_SECOND_APPROVER');
  });

  it('blocks self-approval by the installer', () => {
    const result = evaluatePartGate(
      { ...validClaim, approverAccountId: validClaim.installerAccountId },
      baseContext
    );

    expect(result.allowed).toBe(false);
    expect(result.failures.map((f) => f.code)).toContain('SELF_APPROVAL_FORBIDDEN');
  });

  it('aggregates multiple failures in a single evaluation', () => {
    const result = evaluatePartGate(
      {
        ...validClaim,
        serialNumber: 'SN-USED-001',
        supplierId: 'SUP-BAD-99',
        approverAccountId: validClaim.installerAccountId,
      },
      baseContext
    );

    expect(result.allowed).toBe(false);
    expect(result.failures.map((f) => f.code)).toEqual([
      'DUPLICATE_SERIAL',
      'FLAGGED_SUPPLIER',
      'SELF_APPROVAL_FORBIDDEN',
    ]);
  });
});
