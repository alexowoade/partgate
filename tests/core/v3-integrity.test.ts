import { describe, expect, it } from 'vitest';
import {
  appendToReceiptChain,
  buildAuditEvidencePack,
  generateReceipt,
  verifyReceiptChain,
} from '../../src/core/receipt';
import { computeRecallBlastRadius } from '../../src/core/recall';
import type { ChainedReceipt, PartClaim, SerialLedgerEntry } from '../../src/core/types';

describe('v3.1 Championship end-to-end scenario invariants', () => {
  it('models the exact 4-ticket Aviation MRO demo blast radius for BATCH-2026-Q4', () => {
    const claims: PartClaim[] = [
      {
        issueKey: 'REP-1',
        partNumber: 'HYD-VALVE-44',
        serialNumber: 'SN-1001',
        supplierId: 'SUP-OEM-01',
        batchCode: 'BATCH-2026-Q4',
        lotExpiryDate: '2027-06-30',
        installerAccountId: 'acct-demo-installer',
        approverAccountId: 'acct-demo-qa-lead',
        evaluatedAt: '2026-12-09T12:00:00.000Z',
      },
      {
        issueKey: 'REP-4',
        partNumber: 'HYD-VALVE-44',
        serialNumber: 'SN-4002',
        supplierId: 'SUP-OEM-01',
        batchCode: 'BATCH-2026-Q4',
        lotExpiryDate: '2027-08-15',
        installerAccountId: 'acct-demo-installer',
        approverAccountId: 'acct-demo-qa-lead',
        evaluatedAt: '2026-12-09T12:00:00.000Z',
      },
    ];
    const ledger: Record<string, SerialLedgerEntry> = {
      'SN-1001': {
        serialNumber: 'SN-1001',
        partNumber: 'HYD-VALVE-44',
        issueKey: 'REP-1',
        supplierId: 'SUP-OEM-01',
        batchCode: 'BATCH-2026-Q4',
        receiptHash: 'receipt-hash-1',
        recordedAt: '2026-12-09T12:00:00.000Z',
      },
    };

    const blast = computeRecallBlastRadius(
      { type: 'BATCH', value: 'BATCH-2026-Q4', reason: 'FAA AD' },
      claims,
      ledger
    );

    expect(blast.totalImpacted).toBe(2);
    expect(blast.closedFieldRecallsCount).toBe(1);
    expect(blast.openBlockedRepairsCount).toBe(1);
    expect(blast.impactedItems[0].issueKey).toBe('REP-1');
    expect(blast.impactedItems[0].severity).toBe('CRITICAL_FIELD_RECALL');
    expect(blast.impactedItems[1].issueKey).toBe('REP-4');
    expect(blast.impactedItems[1].severity).toBe('BLOCKED_PRE_INSTALL');
  });

  it('produces a deterministic witness chainHash that catches any KVS history rewrite', () => {
    const r1 = generateReceipt({
      version: '1.0',
      issueKey: 'REP-1',
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-1001',
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q4',
      lotExpiryDate: '2027-06-30',
      installerAccountId: 'acct-1',
      approverAccountId: 'acct-2',
      evaluatedAt: '2026-12-09T12:00:00.000Z',
    });
    const original = appendToReceiptChain([], r1);
    const witnessedHashInJira = original.entry.chainHash;

    // Even if an attacker rewrites KVS with a brand-new valid chain, Jira's witnessed hash disagrees
    const rewritten = generateReceipt({
      ...r1.payload,
      supplierId: 'SUP-BAD-99',
    });
    const forgedChain: ChainedReceipt[] = appendToReceiptChain([], rewritten).chain;
    expect(verifyReceiptChain(forgedChain).valid).toBe(true);
    expect(forgedChain[0].chainHash).not.toBe(witnessedHashInJira);
  });

  it('exports an Audit Evidence Pack whose chainVerification matches verifyReceiptChain', () => {
    const r1 = generateReceipt({
      version: '1.0',
      issueKey: 'REP-1',
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-1001',
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q4',
      installerAccountId: 'acct-1',
      approverAccountId: 'acct-2',
      evaluatedAt: '2026-12-09T12:00:00.000Z',
    });
    const { chain } = appendToReceiptChain([], r1);
    const pack = buildAuditEvidencePack(chain, 'Jira Project REP');
    expect(pack.chainVerification.valid).toBe(true);
    expect(pack.receipts.length).toBe(1);
    expect(pack.chainVerification.headChainHash).toBe(chain[0].chainHash);
  });
});
