import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', async () => (await import('./mocks')).kvsModule);
vi.mock('@forge/api', async () => (await import('./mocks')).apiModule);
vi.mock('@forge/resolver', async () => ({ default: (await import('./mocks')).MockResolver }));

import { applyApproval } from '../../src/core/approval';
import type { PartClaim } from '../../src/core/types';
import {
  checkPartGate,
  draftEscalation,
  previewRecallBlastRadius,
  stagePartClaim,
} from '../../src/forge/actions';
import { handler as fleet } from '../../src/forge/fleetResolver';
import { handler as panel } from '../../src/forge/panelResolver';
import { getPartClaim, getQuarantinedBatches, saveSettings, savePartClaim, upsertSupplier } from '../../src/forge/storage';
import { jira, resetMocks } from './mocks';

const TECH = 'acct-tech';
const QA = 'acct-qa';

const claim = (issueKey: string, overrides: Partial<PartClaim> = {}): PartClaim => ({
  issueKey,
  partNumber: 'HYD-VALVE-44',
  serialNumber: `SN-${issueKey}`,
  supplierId: 'SUP-OEM-01',
  batchCode: 'BATCH-2026-Q4',
  installerAccountId: TECH,
  evaluatedAt: '2026-12-09T12:00:00.000Z',
  ...overrides,
});

const asCaller = (accountId: string) => {
  jira.accountId = accountId;
  return { principal: { accountId } };
};

const panelCall = (name: string, issueKey: string, accountId: string, payload: any = {}) =>
  (panel as any)[name]({ payload, context: { accountId, extension: { issue: { key: issueKey } } } });

const fleetCall = (name: string, accountId: string, payload: any = {}) =>
  (fleet as any)[name]({ payload, context: { accountId, extension: { project: { key: 'REP' } } } });

beforeEach(async () => {
  resetMocks();
  await upsertSupplier({ supplierId: 'SUP-OEM-01', name: 'AeroOEM', status: 'APPROVED' });
});

describe('Rovo / MCP actions respect Jira permissions', () => {
  it('check-part-gate refuses issues the caller cannot see', async () => {
    await savePartClaim(claim('SEC-1'));
    asCaller('acct-outsider');
    const res: any = await checkPartGate({ issueKey: 'SEC-1' });
    expect(res.code).toBe('PERMISSION_DENIED');
    expect(res.claim).toBeUndefined();
  });

  it('check-part-gate falls back to the issue in context and returns a coded NO_CLAIM_LOGGED', async () => {
    jira.permissions['REP-3'] = ['BROWSE_PROJECTS'];
    asCaller(TECH);
    const res: any = await checkPartGate({ issueKey: 'not a key', context: { jira: { issueKey: 'REP-3' } } });
    expect(res.failures[0].code).toBe('NO_CLAIM_LOGGED');
  });

  it('stage-part-claim requires Edit Issues', async () => {
    jira.permissions['REP-1'] = ['BROWSE_PROJECTS'];
    const res: any = await stagePartClaim(
      { issueKey: 'REP-1', partNumber: 'P-1', serialNumber: 'S-1', supplierId: 'SUP-OEM-01' },
      asCaller(TECH)
    );
    expect(res.code).toBe('PERMISSION_DENIED');
    expect(await getPartClaim('REP-1')).toBeNull();
  });

  it('stage-part-claim rejects malformed identifiers before touching storage', async () => {
    jira.permissions['REP-1'] = ['BROWSE_PROJECTS', 'EDIT_ISSUES'];
    const res: any = await stagePartClaim(
      { issueKey: 'REP-1', partNumber: 'P 1; rm', serialNumber: '', supplierId: 'SUP-OEM-01' },
      asCaller(TECH)
    );
    expect(res.staged).toBe(false);
    expect(res.errors.length).toBeGreaterThan(0);
  });

  it('stage-part-claim cannot inject an approver and never touches a signed claim', async () => {
    jira.permissions['REP-1'] = ['BROWSE_PROJECTS', 'EDIT_ISSUES'];
    await savePartClaim(applyApproval(claim('REP-1'), QA, 'TEST'), { allowApproval: true });
    const before = await getPartClaim('REP-1');

    const res: any = await stagePartClaim(
      {
        issueKey: 'REP-1',
        partNumber: 'HYD-VALVE-44',
        serialNumber: 'SN-SWAPPED',
        supplierId: 'SUP-OEM-01',
        approverAccountId: 'acct-mallory',
      },
      asCaller('acct-rovo-user')
    );

    expect(res.staged).toBe(true);
    expect(res.claimUnchanged).toBe(true);
    expect(res.draft.approverAccountId).toBeUndefined();
    expect(res.draft.serialNumber).toBe('SN-SWAPPED');
    expect(await getPartClaim('REP-1')).toEqual(before);
    expect(before?.approverAccountId).toBe(QA);
  });

  it('draft-escalation posts as the calling user and needs Add Comments', async () => {
    jira.permissions['REP-1'] = ['BROWSE_PROJECTS'];
    const denied: any = await draftEscalation({ issueKey: 'REP-1', summary: 'Needs QA' });
    expect(denied.code).toBe('PERMISSION_DENIED');

    jira.permissions['REP-1'] = ['BROWSE_PROJECTS', 'ADD_COMMENTS'];
    const ok: any = await draftEscalation({ issueKey: 'REP-1', summary: 'Needs QA' });
    expect(ok.posted).toBe(true);
    const post = jira.calls.find((c) => c.method === 'POST' && c.path.includes('/comment'));
    expect(post?.actor).toBe('user');
  });

  it('blast radius only lists projects the caller can browse', async () => {
    await savePartClaim(claim('REP-1'));
    await savePartClaim(claim('SEC-1'));
    jira.permissions['REP'] = ['BROWSE_PROJECTS'];
    const res: any = await previewRecallBlastRadius({ targetType: 'BATCH', targetValue: 'BATCH-2026-Q4' });
    expect(res.blastRadius.impactedItems.map((i: any) => i.issueKey)).toEqual(['REP-1']);
    expect(res.blastRadius.hiddenImpactedCount).toBe(1);
  });
});

describe('Second-person sign-off in the issue panel', () => {
  beforeEach(async () => {
    await savePartClaim(claim('REP-1'));
  });

  it('refuses the installer (four-eyes rule)', async () => {
    jira.permissions['REP-1'] = ['TRANSITION_ISSUES'];
    const stored = await getPartClaim('REP-1');
    const res = await panelCall('signOffClaim', 'REP-1', TECH, { reviewedClaim: stored });
    expect(res.error).toContain('SELF_APPROVAL_FORBIDDEN');
  });

  it('refuses a user without Transition Issues permission', async () => {
    jira.permissions['REP-1'] = ['BROWSE_PROJECTS'];
    const stored = await getPartClaim('REP-1');
    const res = await panelCall('signOffClaim', 'REP-1', QA, { reviewedClaim: stored });
    expect(res.error).toContain('Transition Issues');
  });

  it('enforces the configured approver group', async () => {
    jira.permissions['REP-1'] = ['TRANSITION_ISSUES'];
    await saveSettings({ approverGroupName: 'qa-inspectors' });
    const stored = await getPartClaim('REP-1');

    const denied = await panelCall('signOffClaim', 'REP-1', QA, { reviewedClaim: stored });
    expect(denied.error).toContain('qa-inspectors');

    jira.groups = ['qa-inspectors'];
    const ok = await panelCall('signOffClaim', 'REP-1', QA, { reviewedClaim: stored });
    expect(ok.claim.approvalBasis).toBe('GROUP:qa-inspectors');
    expect(ok.evaluation.allowed).toBe(true);
  });

  it('refuses when the claim changed after the approver loaded it', async () => {
    jira.permissions['REP-1'] = ['TRANSITION_ISSUES'];
    const seen = await getPartClaim('REP-1');
    await savePartClaim(claim('REP-1', { serialNumber: 'SN-CHANGED' }));
    const res = await panelCall('signOffClaim', 'REP-1', QA, { reviewedClaim: seen });
    expect(res.error).toContain('changed while you were reviewing');
  });

  it('binds a valid sign-off so the gate passes, and an edit makes the editor the installer', async () => {
    jira.permissions['REP-1'] = ['TRANSITION_ISSUES', 'EDIT_ISSUES'];
    const stored = await getPartClaim('REP-1');
    const ok = await panelCall('signOffClaim', 'REP-1', QA, { reviewedClaim: stored });
    expect(ok.evaluation.allowed).toBe(true);

    const edited = await panelCall('saveClaim', 'REP-1', QA, {
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-NEW',
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q4',
    });
    expect(edited.approvalCleared).toBe(true);
    expect(edited.claim.installerAccountId).toBe(QA);
  });
});

describe('Fleet Command destructive actions need project admin', () => {
  it('anyone with browse can preview, only admins can quarantine', async () => {
    jira.permissions['REP'] = ['BROWSE_PROJECTS'];
    const preview = await fleetCall('runRecallAnalysis', TECH, { targetType: 'BATCH', targetValue: 'BATCH-2026-Q4' });
    expect(preview.error).toBeUndefined();

    const denied = await fleetCall('runRecallAnalysis', TECH, {
      targetType: 'BATCH',
      targetValue: 'BATCH-2026-Q4',
      enforceQuarantine: true,
    });
    expect(denied.error).toContain('administrators');
    expect((await getQuarantinedBatches())['BATCH-2026-Q4']).toBeUndefined();

    jira.permissions['REP'] = ['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'];
    const enforced = await fleetCall('runRecallAnalysis', 'acct-admin', {
      targetType: 'BATCH',
      targetValue: 'BATCH-2026-Q4',
      enforceQuarantine: true,
    });
    expect(enforced.enforced).toBe(true);
    expect((await getQuarantinedBatches())['BATCH-2026-Q4'].status).toBe('QUARANTINED');
  });

  it('recall tickets are created as the admin and registered as exempt from the claim rule', async () => {
    jira.permissions['REP'] = ['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'];
    await savePartClaim(claim('REP-1'));
    const res = await fleetCall('spawnRecallTickets', 'acct-admin', {
      targetType: 'BATCH',
      targetValue: 'BATCH-2026-Q4',
    });
    expect(res.createdKeys).toHaveLength(1);
    const create = jira.calls.find((c) => c.path === '/rest/api/3/issue' && c.method === 'POST');
    expect(create?.actor).toBe('user');
    expect(create?.body).toMatchObject({ fields: { issuetype: { id: '10001' } } });
  });
});
