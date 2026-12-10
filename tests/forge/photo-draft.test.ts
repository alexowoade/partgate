import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', async () => (await import('./mocks')).kvsModule);
vi.mock('@forge/api', async () => (await import('./mocks')).apiModule);
vi.mock('@forge/resolver', async () => ({ default: (await import('./mocks')).MockResolver }));

import { applyApproval } from '../../src/core/approval';
import { draftMatchesClaim, validateDraftInput } from '../../src/core/draft';
import { evaluatePartGate } from '../../src/core/gate';
import type { PartClaim } from '../../src/core/types';
import { stagePartClaim } from '../../src/forge/actions';
import { handler as panel } from '../../src/forge/panelResolver';
import { getDraft, getGateContext, getPartClaim, savePartClaim, upsertSupplier } from '../../src/forge/storage';
import { run as validate } from '../../src/forge/validator';
import { jira, resetMocks, store } from './mocks';

const TECH = 'acct-tech';
const QA = 'acct-qa';
const KEY = 'REP-1';

const signedClaim = (): PartClaim =>
  applyApproval(
    {
      issueKey: KEY,
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-1001',
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q4',
      lotExpiryDate: '2030-06-30',
      installerAccountId: TECH,
      evaluatedAt: '2026-12-09T12:00:00.000Z',
    },
    QA,
    'PERMISSION:TRANSITION_ISSUES',
    '2026-12-09T13:00:00.000Z'
  );

const rawClaim = () => JSON.stringify(store.get(`partgate:claim:${KEY}`));
const gateCodes = async () => {
  const c = await getPartClaim(KEY);
  return evaluatePartGate({ ...c!, evaluatedAt: '2026-12-10T12:00:00.000Z' }, await getGateContext()).failures.map((f) => f.code);
};
const stage = (fields: Record<string, unknown>, accountId = TECH) => {
  jira.accountId = accountId;
  return stagePartClaim({ issueKey: KEY, sourceType: 'PHOTO', sourceNote: 'Nameplate photo', ...fields }, { principal: { accountId } }) as Promise<any>;
};
const panelCall = (name: string, payload: any = {}, accountId = TECH) => {
  jira.accountId = accountId;
  return (panel as any)[name]({ payload, context: { accountId, extension: { issue: { key: KEY } } } });
};

beforeEach(async () => {
  resetMocks();
  jira.permissions[KEY] = ['BROWSE_PROJECTS', 'EDIT_ISSUES', 'TRANSITION_ISSUES'];
  await upsertSupplier({ supplierId: 'SUP-OEM-01', name: 'AeroOEM', status: 'APPROVED' });
  await savePartClaim(signedClaim(), { allowApproval: true });
});

describe('Staging bug regression: a cancelled draft leaves the ticket exactly as it was', () => {
  it('stage a different photo reading, cancel it, and the sign-off still stands', async () => {
    const before = rawClaim();
    expect(await gateCodes()).toEqual([]);

    const staged = await stage({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1007' });
    expect(staged.staged).toBe(true);
    expect(rawClaim()).toBe(before);
    expect(await gateCodes()).toEqual([]);

    const cancelled = await panelCall('discardDraft');
    expect(cancelled.discarded).toBe(true);
    expect(await getDraft(KEY)).toBeNull();
    expect(rawClaim()).toBe(before);
    expect(await gateCodes()).toEqual([]);
    expect((await validate({ issue: { key: KEY } })).result).toBe(true);
  });

  it('a photo that matches the logged claim creates no draft and changes nothing', async () => {
    const before = rawClaim();
    const res = await stage({ partNumber: 'hyd-valve-44', serialNumber: 'sn-1001' });
    expect(res.staged).toBe(false);
    expect(res.matchesLoggedClaim).toBe(true);
    expect(await getDraft(KEY)).toBeNull();
    expect(rawClaim()).toBe(before);
    expect(await gateCodes()).toEqual([]);
  });

  it('the panel reports a pre-v4 sign-off (no digest) as legacy, which is why it is STALE', async () => {
    const legacy = { ...signedClaim() };
    delete legacy.approvedClaimDigest;
    delete legacy.approvedAt;
    store.set(`partgate:claim:${KEY}`, legacy);

    expect(await gateCodes()).toEqual(['STALE_APPROVAL']);
    const state = await panelCall('getGateState', {}, QA);
    expect(state.legacyApproval).toBe(true);
    // Staging and cancelling does not change a legacy claim either.
    const before = rawClaim();
    await stage({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-9999' });
    await panelCall('discardDraft');
    expect(rawClaim()).toBe(before);
  });
});

describe('Photo suggestion draft isolation', () => {
  it('stores the draft under its own key, without approval fields, and the gate ignores it', async () => {
    const res = await stage({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1007', approverAccountId: 'acct-mallory', approvedClaimDigest: 'x' });
    const draft = await getDraft(KEY);
    expect(draft).toMatchObject({ issueKey: KEY, partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1007', source: 'ROVO_CHAT_PHOTO' });
    for (const field of ['approverAccountId', 'approvedAt', 'approvedClaimDigest', 'approvalBasis', 'installerAccountId']) {
      expect(draft).not.toHaveProperty(field);
    }
    expect(res.missingFields).toEqual(['supplierId']);
    expect(Object.keys(store.get(`partgate:claim:${KEY}`) as object).sort()).toEqual(Object.keys(signedClaim()).sort());
    expect(await gateCodes()).toEqual([]);
  });

  it('previews the part rules when a supplier is given, without saving a claim', async () => {
    await upsertSupplier({ supplierId: 'SUP-BAD-99', name: 'Grey', status: 'FLAGGED', reason: 'Counterfeit' });
    const res = await stage({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-2002', supplierId: 'SUP-BAD-99' });
    expect(res.previewIfConfirmed.verdict).toBe('PART_REJECTED');
    expect(res.previewIfConfirmed.failures.map((f: any) => f.code)).toEqual(['FLAGGED_SUPPLIER']);
    expect(await gateCodes()).toEqual([]);
  });

  it('requires Browse and Edit, and validates identifiers', async () => {
    jira.permissions[KEY] = ['BROWSE_PROJECTS'];
    expect((await stage({ partNumber: 'P-1', serialNumber: 'S-1' })).code).toBe('PERMISSION_DENIED');
    jira.permissions[KEY] = ['BROWSE_PROJECTS', 'EDIT_ISSUES'];
    expect((await stage({ partNumber: 'P 1;', serialNumber: '' })).errors.length).toBe(2);
    expect(await getDraft(KEY)).toBeNull();
  });
});

describe('Human confirmation in the panel', () => {
  it('confirm writes through savePartClaim, clears the draft, and a changed claim needs a new sign-off', async () => {
    await stage({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1007', supplierId: 'SUP-OEM-01', batchCode: 'BATCH-2026-Q4', lotExpiryDate: '2030-06-30' });
    const res = await panelCall('confirmDraft', {}, 'acct-tech-2');
    expect(res.claim.serialNumber).toBe('SN-1007');
    expect(res.claim.installerAccountId).toBe('acct-tech-2');
    expect(res.approvalCleared).toBe(true);
    expect(res.claim.approverAccountId).toBeUndefined();
    expect(await getDraft(KEY)).toBeNull();
    expect(await gateCodes()).toEqual(['MISSING_SECOND_APPROVER']);
  });

  it('edit before saving: corrected values override the draft', async () => {
    await stage({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1OO7' });
    const res = await panelCall('confirmDraft', {
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-1007',
      supplierId: 'SUP-OEM-01',
      batchCode: '',
      lotExpiryDate: '',
    });
    expect(res.claim.serialNumber).toBe('SN-1007');
    expect(await getDraft(KEY)).toBeNull();
  });

  it('a draft without a supplier cannot be confirmed as-is; the draft and claim stay put', async () => {
    const before = rawClaim();
    await stage({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1007' });
    const res = await panelCall('confirmDraft', { supplierId: '' });
    expect(res.errors).toEqual(['Supplier ID is required.']);
    expect(await getDraft(KEY)).not.toBeNull();
    expect(rawClaim()).toBe(before);
  });

  it('discard requires Edit Issues', async () => {
    await stage({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1007' });
    jira.permissions[KEY] = ['BROWSE_PROJECTS'];
    const res = await panelCall('discardDraft');
    expect(res.error).toContain('EDIT_ISSUES');
    expect(await getDraft(KEY)).not.toBeNull();
  });

  it('getGateState returns the pending draft alongside the unchanged claim', async () => {
    await stage({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1007' });
    const state = await panelCall('getGateState', {}, QA);
    expect(state.draft.serialNumber).toBe('SN-1007');
    expect(state.claim.serialNumber).toBe('SN-1001');
    expect(state.evaluation.allowed).toBe(true);
    expect(state.legacyApproval).toBe(false);
  });
});

describe('Draft helpers', () => {
  it('validateDraftInput requires part and serial, allows missing supplier', () => {
    const ok = validateDraftInput({ partNumber: 'hyd-valve-44', serialNumber: 'sn-1', supplierId: '' });
    expect(ok).toEqual({ ok: true, value: { partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1' } });
    const bad = validateDraftInput({ partNumber: '', serialNumber: 'S', lotExpiryDate: '2027-02-30' });
    expect(bad.ok).toBe(false);
  });

  it('draftMatchesClaim compares only the fields the draft provides', () => {
    const c = signedClaim();
    expect(draftMatchesClaim({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1001' }, c)).toBe(true);
    expect(draftMatchesClaim({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1001', supplierId: 'SUP-X' }, c)).toBe(false);
    expect(draftMatchesClaim({ partNumber: 'HYD-VALVE-44', serialNumber: 'SN-1002' }, c)).toBe(false);
  });
});
