import { describe, expect, it } from 'vitest';
import { computeRecallBlastRadius } from '../../src/core/recall';
import type { PartClaim, SerialLedgerEntry } from '../../src/core/types';

const claims: PartClaim[] = [
  {
    issueKey: 'REP-1',
    partNumber: 'HYD-VALVE-44',
    serialNumber: 'SN-100',
    supplierId: 'SUP-OEM-01',
    batchCode: 'BATCH-2026-Q4',
    installerAccountId: 'u1',
    approverAccountId: 'u2',
    evaluatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    issueKey: 'REP-2',
    partNumber: 'HYD-VALVE-44',
    serialNumber: 'SN-101',
    supplierId: 'SUP-OEM-01',
    batchCode: 'BATCH-2026-Q4',
    installerAccountId: 'u1',
    evaluatedAt: '2026-12-05T00:00:00.000Z',
  },
  {
    issueKey: 'REP-3',
    partNumber: 'ACT-900',
    serialNumber: 'SN-200',
    supplierId: 'SUP-BAD-99',
    batchCode: 'BATCH-2026-X1',
    installerAccountId: 'u1',
    evaluatedAt: '2026-12-06T00:00:00.000Z',
  },
];

const ledger: Record<string, SerialLedgerEntry> = {
  'SN-100': {
    serialNumber: 'SN-100',
    partNumber: 'HYD-VALVE-44',
    issueKey: 'REP-1',
    supplierId: 'SUP-OEM-01',
    batchCode: 'BATCH-2026-Q4',
    receiptHash: 'hash-rep-1',
    recordedAt: '2026-12-01T00:00:00.000Z',
  },
};

describe('Recall Blast-Radius Engine', () => {
  it('separates closed field recalls from open blocked repairs for a batch quarantine', () => {
    const blast = computeRecallBlastRadius(
      { type: 'BATCH', value: 'batch-2026-q4', reason: 'Seal failure' },
      claims,
      ledger
    );
    expect(blast.totalImpacted).toBe(2);
    expect(blast.closedFieldRecallsCount).toBe(1);
    expect(blast.openBlockedRepairsCount).toBe(1);
    expect(blast.impactedItems[0]).toMatchObject({
      issueKey: 'REP-1',
      state: 'CLOSED_VERIFIED',
      severity: 'CRITICAL_FIELD_RECALL',
    });
    expect(blast.impactedItems[1]).toMatchObject({
      issueKey: 'REP-2',
      state: 'OPEN_STAGED',
      severity: 'BLOCKED_PRE_INSTALL',
    });
  });

  it('computes supplier-level recall exposure across open repairs', () => {
    const blast = computeRecallBlastRadius(
      { type: 'SUPPLIER', value: 'SUP-BAD-99', reason: 'Counterfeit parts' },
      claims,
      ledger
    );
    expect(blast.totalImpacted).toBe(1);
    expect(blast.closedFieldRecallsCount).toBe(0);
    expect(blast.openBlockedRepairsCount).toBe(1);
    expect(blast.impactedItems[0].issueKey).toBe('REP-3');
  });

  it('enriches legacy ledger entries missing supplierId/batchCode from linked claims', () => {
    const legacyLedger: Record<string, SerialLedgerEntry> = {
      'SN-100': {
        serialNumber: 'SN-100',
        partNumber: 'HYD-VALVE-44',
        issueKey: 'REP-1',
        receiptHash: 'legacy-hash',
        recordedAt: '2026-11-20T00:00:00.000Z',
      },
    };
    const blast = computeRecallBlastRadius(
      { type: 'BATCH', value: 'BATCH-2026-Q4', reason: 'Legacy lookup' },
      claims,
      legacyLedger
    );
    expect(blast.closedFieldRecallsCount).toBe(1);
    expect(blast.impactedItems[0].supplierId).toBe('SUP-OEM-01');
  });

  it('returns zero exposure when no tickets match the target', () => {
    const blast = computeRecallBlastRadius(
      { type: 'BATCH', value: 'BATCH-NONE', reason: 'Test' },
      claims,
      ledger
    );
    expect(blast.totalImpacted).toBe(0);
    expect(blast.impactedItems).toEqual([]);
  });
});
