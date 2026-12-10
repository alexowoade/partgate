import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', async () => (await import('./mocks')).kvsModule);
vi.mock('@forge/api', async () => (await import('./mocks')).apiModule);

import { applyApproval } from '../../src/core/approval';
import { generateReceipt, verifyReceiptChain } from '../../src/core/receipt';
import type { PartClaim, ReceiptPayload } from '../../src/core/types';
import { run as validate } from '../../src/forge/validator';
import {
  appendChainedReceipt,
  getAllPartClaims,
  getPartClaim,
  getReceiptChain,
  getSerialLedger,
  getSuppliers,
  lockSerialInLedger,
  markRecallTicket,
  savePartClaim,
  upsertSupplier,
} from '../../src/forge/storage';
import { jira, kvsFailures, resetMocks, store } from './mocks';

const payload = (issueKey: string, serialNumber: string): ReceiptPayload => ({
  version: '1.0',
  issueKey,
  partNumber: 'HYD-VALVE-44',
  serialNumber,
  supplierId: 'SUP-OEM-01',
  batchCode: 'N/A',
  installerAccountId: 'acct-tech',
  approverAccountId: 'acct-qa',
  evaluatedAt: '2026-12-09T12:00:00.000Z',
});

const claim = (issueKey: string, serialNumber: string): PartClaim => ({
  issueKey,
  partNumber: 'HYD-VALVE-44',
  serialNumber,
  supplierId: 'SUP-OEM-01',
  batchCode: 'BATCH-2026-Q3',
  lotExpiryDate: '2030-01-01',
  installerAccountId: 'acct-tech',
  evaluatedAt: '2026-12-09T12:00:00.000Z',
});

async function saveApproved(c: PartClaim) {
  await savePartClaim(applyApproval(c, 'acct-qa', 'TEST'), { allowApproval: true });
}

beforeEach(async () => {
  resetMocks();
  await upsertSupplier({ supplierId: 'SUP-OEM-01', name: 'AeroOEM', status: 'APPROVED' });
});

describe('storage: concurrency', () => {
  it('appends 12 concurrent receipts with unique sequence numbers and a valid chain', async () => {
    const receipts = Array.from({ length: 12 }, (_, i) => generateReceipt(payload(`REP-${i + 1}`, `SN-${i}`)));
    const entries = await Promise.all(receipts.map((r) => appendChainedReceipt(r)));

    const seqs = entries.map((e) => e.sequenceNumber).sort((a, b) => a - b);
    expect(seqs).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));

    const chain = await getReceiptChain();
    expect(chain).toHaveLength(12);
    expect(verifyReceiptChain(chain).valid).toBe(true);
  });

  it('lets exactly one issue lock a serial when several race for it', async () => {
    const results = await Promise.all(
      ['REP-1', 'REP-2', 'REP-3', 'REP-4'].map((issueKey) =>
        lockSerialInLedger({
          serialNumber: 'SN-RACE',
          partNumber: 'HYD-VALVE-44',
          issueKey,
          receiptHash: issueKey,
          recordedAt: '2026-12-09T12:00:00.000Z',
        })
      )
    );
    expect(results.filter((r) => r.locked)).toHaveLength(1);
    expect(Object.keys(await getSerialLedger())).toEqual(['HYD-VALVE-44::SN-RACE']);
  });

  it('re-locking a serial for the same issue is idempotent', async () => {
    const entry = {
      serialNumber: 'SN-1',
      partNumber: 'P-1',
      issueKey: 'REP-1',
      receiptHash: 'h1',
      recordedAt: '2026-12-09T12:00:00.000Z',
    };
    expect((await lockSerialInLedger(entry)).locked).toBe(true);
    expect((await lockSerialInLedger({ ...entry, receiptHash: 'h2' })).locked).toBe(true);
  });

  it('keeps every claim when many are saved concurrently (no shared index to lose)', async () => {
    await Promise.all(Array.from({ length: 25 }, (_, i) => savePartClaim(claim(`REP-${i + 1}`, `SN-${i}`))));
    expect(await getAllPartClaims()).toHaveLength(25);
  });
});

describe('storage: approval protection', () => {
  it('ignores approval fields from ordinary writers', async () => {
    const forged = applyApproval(claim('REP-1', 'SN-1'), 'acct-mallory', 'FORGED');
    const { claim: saved } = await savePartClaim(forged);
    expect(saved.approverAccountId).toBeUndefined();
    expect(saved.approvedClaimDigest).toBeUndefined();
  });

  it('keeps the approval when a re-save does not change the content', async () => {
    await saveApproved(claim('REP-1', 'SN-1'));
    const { claim: saved, approvalCleared } = await savePartClaim(claim('rep-1', ' sn-1 '));
    expect(approvalCleared).toBe(false);
    expect(saved.approverAccountId).toBe('acct-qa');
  });

  it('clears the approval when the content changes', async () => {
    await saveApproved(claim('REP-1', 'SN-1'));
    const { claim: saved, approvalCleared } = await savePartClaim(claim('REP-1', 'SN-SWAPPED'));
    expect(approvalCleared).toBe(true);
    expect(saved.approverAccountId).toBeUndefined();
    expect((await getPartClaim('REP-1'))?.approverAccountId).toBeUndefined();
  });
});

describe('storage: pre-v4 data compatibility', () => {
  it('merges the legacy supplier map with per-key records', async () => {
    store.set('partgate:suppliers', {
      'SUP-OLD': { supplierId: 'SUP-OLD', name: 'Old', status: 'APPROVED' },
      'SUP-OEM-01': { supplierId: 'SUP-OEM-01', name: 'Stale name', status: 'FLAGGED' },
    });
    const suppliers = await getSuppliers();
    expect(suppliers['SUP-OLD'].name).toBe('Old');
    expect(suppliers['SUP-OEM-01'].status).toBe('APPROVED');
  });

  it('migrates a legacy single-array chain before appending', async () => {
    const first = await appendChainedReceipt(generateReceipt(payload('REP-1', 'SN-1')));
    store.delete('partgate:chain:item:1');
    store.set('partgate:receipt-chain', [first]);

    const second = await appendChainedReceipt(generateReceipt(payload('REP-2', 'SN-2')));
    expect(second.sequenceNumber).toBe(2);
    expect(verifyReceiptChain(await getReceiptChain()).valid).toBe(true);
  });

  it('honours serial locks written by v3 under the serial-only key', async () => {
    store.set('partgate:serial:SN-V3', {
      serialNumber: 'SN-V3',
      partNumber: 'HYD-VALVE-44',
      issueKey: 'REP-OLD',
      receiptHash: 'x',
      recordedAt: '2026-11-01T00:00:00.000Z',
    });
    const res = await lockSerialInLedger({
      serialNumber: 'SN-V3',
      partNumber: 'HYD-VALVE-44',
      issueKey: 'REP-NEW',
      receiptHash: 'y',
      recordedAt: '2026-12-09T00:00:00.000Z',
    });
    expect(res.locked).toBe(false);
  });
});

describe('workflow validator', () => {
  it('blocks with NO_CLAIM_LOGGED when nothing is logged', async () => {
    const res = await validate({ issue: { key: 'REP-1' } });
    expect(res.result).toBe(false);
    expect(res.errorMessage).toContain('NO_CLAIM_LOGGED');
  });

  it('lets a registered recall ticket close without a claim', async () => {
    await markRecallTicket({
      issueKey: 'REP-9',
      sourceIssueKey: 'REP-1',
      targetType: 'BATCH',
      targetValue: 'BATCH-1',
      createdAt: '2026-12-09T00:00:00.000Z',
      createdByAccountId: 'acct-admin',
    });
    expect((await validate({ issue: { key: 'REP-9' } })).result).toBe(true);
  });

  it('passes an approved claim, chains one receipt, locks the serial, and posts a witness as the app', async () => {
    await saveApproved(claim('REP-1', 'SN-1'));
    const res = await validate({ issue: { key: 'REP-1' } });
    expect(res).toEqual({ result: true });

    const chain = await getReceiptChain();
    expect(chain).toHaveLength(1);
    expect(Object.values(await getSerialLedger())[0].issueKey).toBe('REP-1');
    const witness = jira.calls.find((c) => c.path.includes('/issue/REP-1/comment'));
    expect(witness?.actor).toBe('app');
  });

  it('is idempotent when the same unchanged claim is closed again', async () => {
    await saveApproved(claim('REP-1', 'SN-1'));
    await validate({ issue: { key: 'REP-1' } });
    await validate({ issue: { key: 'REP-1' } });
    expect(await getReceiptChain()).toHaveLength(1);
    expect(jira.calls.filter((c) => c.path.includes('/comment'))).toHaveLength(1);
  });

  it('blocks a claim edited behind the approver\'s back (STALE_APPROVAL)', async () => {
    await saveApproved(claim('REP-1', 'SN-1'));
    const raw = store.get('partgate:claim:REP-1') as PartClaim;
    store.set('partgate:claim:REP-1', { ...raw, supplierId: 'SUP-OEM-01', serialNumber: 'SN-OTHER' });
    const res = await validate({ issue: { key: 'REP-1' } });
    expect(res.result).toBe(false);
    expect(res.errorMessage).toContain('STALE_APPROVAL');
  });

  it('lets only one of two concurrent closes with the same physical part through', async () => {
    await saveApproved(claim('REP-1', 'SN-DUP'));
    await saveApproved(claim('REP-2', 'SN-DUP'));
    const results = await Promise.all([
      validate({ issue: { key: 'REP-1' } }),
      validate({ issue: { key: 'REP-2' } }),
    ]);
    expect(results.filter((r) => r.result)).toHaveLength(1);
    expect(results.find((r) => !r.result)?.errorMessage).toContain('DUPLICATE_SERIAL');
    expect(await getReceiptChain()).toHaveLength(1);
  });

  it('fails closed when storage errors mid-verification', async () => {
    await saveApproved(claim('REP-1', 'SN-1'));
    kvsFailures.failNextSet = true;
    const res = await validate({ issue: { key: 'REP-1' } });
    expect(res.result).toBe(false);
    expect(res.errorMessage).toContain('blocked to stay safe');
  });
});
