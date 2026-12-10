import { describe, expect, it } from 'vitest';
import { applyApproval } from '../../src/core/approval';
import { evaluatePartGate, type GateContext } from '../../src/core/gate';
import type { PartClaim } from '../../src/core/types';

const baseContext: GateContext = {
  suppliers: {
    'SUP-OEM-01': { supplierId: 'SUP-OEM-01', name: 'AeroOEM Corp', status: 'APPROVED' },
    'SUP-BAD-99': {
      supplierId: 'SUP-BAD-99',
      name: 'GreyMarket Parts Co',
      status: 'FLAGGED',
      reason: 'Counterfeit batch reported',
    },
    'SUP-SUSP-02': {
      supplierId: 'SUP-SUSP-02',
      name: 'Suspended Aero Ltd',
      status: 'SUSPENDED',
      reason: 'ISO 9100 cert revoked',
    },
  },
  serialLedger: {
    'SN-USED-001': {
      serialNumber: 'SN-USED-001',
      partNumber: 'HYD-VALVE-44',
      issueKey: 'REP-10',
      receiptHash: 'abc123',
      recordedAt: '2026-11-01T10:00:00.000Z',
    },
  },
  quarantinedBatches: {
    'BATCH-2026-Q4': {
      batchCode: 'BATCH-2026-Q4',
      supplierId: 'SUP-OEM-01',
      status: 'QUARANTINED',
      reason: 'FAA Airworthiness Directive AD-2026-19',
      quarantinedAt: '2026-12-01T00:00:00.000Z',
    },
    'BATCH-CLEARED-01': {
      batchCode: 'BATCH-CLEARED-01',
      status: 'CLEARED',
      reason: 'Lab re-test passed',
      quarantinedAt: '2026-11-15T00:00:00.000Z',
    },
  },
};

const validClaim: PartClaim = {
  issueKey: 'REP-50',
  partNumber: 'HYD-VALVE-44',
  serialNumber: 'SN-NEW-9001',
  supplierId: 'SUP-OEM-01',
  batchCode: 'BATCH-2026-Q3',
  lotExpiryDate: '2027-06-30',
  installerAccountId: 'acct-installer',
  approverAccountId: 'acct-qa-lead',
  evaluatedAt: '2026-12-09T12:00:00.000Z',
};

const signed = (claim: PartClaim): PartClaim =>
  applyApproval(claim, claim.approverAccountId ?? '', 'TEST', '2026-12-09T11:00:00.000Z');

describe('PartGate v3 deterministic rules (batch quarantine & lot expiry)', () => {
  it('blocks a part belonging to a quarantined batch', () => {
    const res = evaluatePartGate({ ...validClaim, batchCode: 'batch-2026-q4' }, baseContext);
    expect(res.allowed).toBe(false);
    expect(res.failures.map((f) => f.code)).toContain('QUARANTINED_BATCH');
  });

  it('allows a part belonging to a cleared batch', () => {
    const res = evaluatePartGate(signed({ ...validClaim, batchCode: 'BATCH-CLEARED-01' }), baseContext);
    expect(res.allowed).toBe(true);
    expect(res.receipt?.payload.batchCode).toBe('BATCH-CLEARED-01');
  });

  it('blocks an expired part lot', () => {
    const res = evaluatePartGate({ ...validClaim, lotExpiryDate: '2026-12-08' }, baseContext);
    expect(res.allowed).toBe(false);
    expect(res.failures.map((f) => f.code)).toContain('EXPIRED_PART_LOT');
  });

  it('allows a part lot expiring on the exact evaluation date', () => {
    const res = evaluatePartGate(signed({ ...validClaim, lotExpiryDate: '2026-12-09' }), baseContext);
    expect(res.allowed).toBe(true);
    expect(res.receipt?.payload.lotExpiryDate).toBe('2026-12-09');
  });

  it('rejects malformed lot expiry dates as INVALID_CLAIM_FIELDS', () => {
    const res = evaluatePartGate({ ...validClaim, lotExpiryDate: '2026-02-31' }, baseContext);
    expect(res.allowed).toBe(false);
    expect(res.failures.map((f) => f.code)).toContain('INVALID_CLAIM_FIELDS');
  });

  it('blocks a SUSPENDED supplier under FLAGGED_SUPPLIER with status metadata', () => {
    const res = evaluatePartGate({ ...validClaim, supplierId: 'SUP-SUSP-02' }, baseContext);
    expect(res.allowed).toBe(false);
    expect(res.failures[0].code).toBe('FLAGGED_SUPPLIER');
    expect(res.failures[0].meta?.supplierStatus).toBe('SUSPENDED');
  });

  it('aggregates quarantined batch, expired lot, duplicate serial, and self-approval simultaneously', () => {
    const res = evaluatePartGate(
      {
        ...validClaim,
        serialNumber: 'SN-USED-001',
        batchCode: 'BATCH-2026-Q4',
        lotExpiryDate: '2025-01-01',
        approverAccountId: 'acct-installer',
      },
      baseContext
    );
    expect(res.allowed).toBe(false);
    expect(res.failures.map((f) => f.code)).toEqual(
      expect.arrayContaining([
        'DUPLICATE_SERIAL',
        'QUARANTINED_BATCH',
        'EXPIRED_PART_LOT',
        'SELF_APPROVAL_FORBIDDEN',
      ])
    );
  });
});
