import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const twg = vi.hoisted(() => ({
  setCalls: [] as any[],
  deleteCalls: [] as any[],
  rejectIds: new Set<string>(),
  fail: false,
}));

vi.mock('@forge/kvs', async () => (await import('./mocks')).kvsModule);
vi.mock('@forge/api', async () => (await import('./mocks')).apiModule);
vi.mock('@forge/resolver', async () => ({ default: (await import('./mocks')).MockResolver }));
vi.mock('@forge/teamwork-graph', () => ({
  types: {},
  graph: {
    setObjects: async (req: any) => {
      twg.setCalls.push(req);
      if (twg.fail) return { success: false, error: 'Teamwork Graph unavailable' };
      const rejected = req.objects
        .filter((o: any) => twg.rejectIds.has(o.id))
        .map((o: any) => ({ key: { entityType: 'atlassian:document', entityId: { entityId: o.id } }, errors: [{ message: 'bad', key: 'x' }] }));
      return { success: true, results: { accepted: [], rejected } };
    },
    deleteObjectsByExternalId: async (req: any) => {
      twg.deleteCalls.push(req);
      return { success: true };
    },
  },
}));

import { applyApproval } from '../../src/core/approval';
import { buildReceiptDocument } from '../../src/core/graphDocuments';
import { appendToReceiptChain, buildReceiptProof, generateReceipt, verifyReceiptProof } from '../../src/core/receipt';
import type { ChainedReceipt, PartClaim, ReceiptPayload } from '../../src/core/types';
import { getReceiptProof, simulateGate } from '../../src/forge/actions';
import { handler as admin } from '../../src/forge/adminResolver';
import { handler as fleet } from '../../src/forge/fleetResolver';
import { getConnectorStatus, onConnectionChange, publishReceipt, syncAll } from '../../src/forge/graphConnector';
import {
  appendChainedReceipt,
  lockSerialInLedger,
  savePartClaim,
  saveSettings,
  setBatchQuarantine,
  upsertSupplier,
} from '../../src/forge/storage';
import { run as validate } from '../../src/forge/validator';
import { jira, resetMocks, store } from './mocks';

const CLOUD = '11111111-2222-3333-4444-555555555555';
const payload = (issueKey: string, serialNumber: string, batchCode = 'BATCH-1'): ReceiptPayload => ({
  version: '1.0',
  issueKey,
  partNumber: 'HYD-VALVE-44',
  serialNumber,
  supplierId: 'SUP-OEM-01',
  batchCode,
  installerAccountId: 'acct-tech',
  approverAccountId: 'acct-qa',
  evaluatedAt: '2026-12-09T12:00:00.000Z',
});

const connect = () => onConnectionChange({ body: { action: 'CREATED', name: 'PartGate', connectionId: 'conn-1' } });
const optIn = (keys: string[]) =>
  saveSettings({ graphPublishProjectKeys: keys, graphPublishAcknowledgedAt: '2026-12-09T00:00:00.000Z', graphPublishAcknowledgedBy: 'acct-admin' });
const sentIds = () => twg.setCalls.flatMap((c) => c.objects.map((o: any) => o.id));

beforeEach(async () => {
  resetMocks();
  twg.setCalls = [];
  twg.deleteCalls = [];
  twg.rejectIds = new Set();
  twg.fail = false;
  store.set('partgate:twg:site', 'https://acme.atlassian.net');
  await upsertSupplier({ supplierId: 'SUP-OEM-01', name: 'AeroOEM', status: 'APPROVED' });
});

describe('Teamwork Graph documents', () => {
  it('builds a workspace-scoped receipt document linked to its work item, with no account IDs', () => {
    const receipt = appendToReceiptChain([], generateReceipt(payload('REP-1', 'SN-1'))).entry;
    const doc = buildReceiptDocument(receipt, 'https://acme.atlassian.net/');
    expect(doc.id).toBe('partgate-receipt-1');
    expect(doc.url).toBe('https://acme.atlassian.net/browse/REP-1');
    expect(doc.associations?.set).toEqual([{ associationType: 'issueIdOrKeys', values: ['REP-1'] }]);
    expect(doc.permissions).toEqual([{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }]);
    expect(doc['atlassian:document'].content.text).toContain(receipt.chainHash);
    expect(JSON.stringify(doc)).not.toContain('acct-');
  });
});

describe('graph:connector publishing', () => {
  it('publishes nothing until an admin connects and opts projects in', async () => {
    const receipt = await appendChainedReceipt(generateReceipt(payload('REP-1', 'SN-1')));
    expect((await publishReceipt(receipt)).skipped).toEqual(['NOT_CONNECTED']);

    await connect();
    expect(twg.setCalls).toHaveLength(0);
    expect((await publishReceipt(receipt)).skipped).toEqual(['PROJECT_NOT_PUBLISHED']);

    await saveSettings({ graphPublishProjectKeys: ['REP'] });
    expect((await publishReceipt(receipt)).skipped).toEqual(['PROJECT_NOT_PUBLISHED']);
  });

  it('full sync publishes opted-in receipts only and active recalls, then mirrors opt-outs', async () => {
    await appendChainedReceipt(generateReceipt(payload('REP-1', 'SN-1')));
    await appendChainedReceipt(generateReceipt(payload('SEC-1', 'SN-2')));
    await lockSerialInLedger({ serialNumber: 'SN-1', partNumber: 'HYD-VALVE-44', issueKey: 'REP-1', batchCode: 'BATCH-1', receiptHash: 'h', recordedAt: '2026-12-09T00:00:00.000Z' });
    await lockSerialInLedger({ serialNumber: 'SN-2', partNumber: 'HYD-VALVE-44', issueKey: 'SEC-1', batchCode: 'BATCH-1', receiptHash: 'h', recordedAt: '2026-12-09T00:00:00.000Z' });
    await setBatchQuarantine({ batchCode: 'BATCH-1', status: 'QUARANTINED', reason: 'AD-2026-19', quarantinedAt: '2026-12-09T00:00:00.000Z' });
    await optIn(['REP']);
    await connect();

    expect(sentIds().sort()).toEqual(['partgate-recall-batch-batch-1', 'partgate-receipt-1']);
    const advisory = twg.setCalls.flatMap((c) => c.objects).find((o: any) => o.id.startsWith('partgate-recall'));
    expect(advisory.associations.set[0].values).toEqual(['REP-1']);
    expect(advisory['atlassian:document'].content.text).not.toContain('SEC-1');

    // Opt the project out: the receipt is deleted from the graph (mirror semantics).
    await saveSettings({});
    const result = await syncAll();
    expect(twg.deleteCalls.flatMap((c) => c.externalIds)).toContain('partgate-receipt-1');
    expect(result.deleted).toBeGreaterThan(0);
  });

  it('does not resend immutable receipts on a second sync and records rejections', async () => {
    await appendChainedReceipt(generateReceipt(payload('REP-1', 'SN-1')));
    await appendChainedReceipt(generateReceipt(payload('REP-2', 'SN-2')));
    await optIn(['REP']);
    twg.rejectIds.add('partgate-receipt-2');
    await connect();
    expect((await getConnectorStatus()).publishedReceipts).toBe(1);

    twg.setCalls = [];
    twg.rejectIds.clear();
    await syncAll();
    expect(sentIds()).toEqual(['partgate-receipt-2']);
  });

  it('clears publish markers when the admin disconnects', async () => {
    await appendChainedReceipt(generateReceipt(payload('REP-1', 'SN-1')));
    await optIn(['REP']);
    await connect();
    await onConnectionChange({ body: { action: 'DELETED', connectionId: 'conn-1' } });
    const status = await getConnectorStatus();
    expect(status.connected).toBe(false);
    expect(status.publishedReceipts).toBe(0);
  });

  it('never blocks a close when Teamwork Graph fails', async () => {
    await optIn(['REP']);
    await connect();
    twg.fail = true;
    const claim: PartClaim = applyApproval(
      { issueKey: 'REP-9', partNumber: 'P-9', serialNumber: 'SN-9', supplierId: 'SUP-OEM-01', installerAccountId: 'acct-tech', evaluatedAt: '2026-12-09T12:00:00.000Z' },
      'acct-qa',
      'TEST'
    );
    await savePartClaim(claim, { allowApproval: true });
    expect(await validate({ issue: { key: 'REP-9' } })).toEqual({ result: true });
    expect(twg.setCalls.length).toBeGreaterThan(0);
  });

  it('admin opt-in requires the visibility acknowledgement', async () => {
    jira.globalPermissions = ['ADMINISTER'];
    const call = (p: any) => (admin as any).saveSettings({ payload: p, context: { accountId: 'acct-admin' } });
    expect((await call({ graphPublishProjectKeys: 'REP' })).error).toContain('everyone on this site');
    const ok = await call({ graphPublishProjectKeys: 'REP', graphPublishAcknowledged: true });
    expect(ok.settings.graphPublishProjectKeys).toEqual(['REP']);
    expect(ok.settings.graphPublishAcknowledgedBy).toBe('acct-admin');
  });
});

describe('MCP: simulate-gate', () => {
  it('rejects a reused serial and an expired lot without saving anything', async () => {
    await lockSerialInLedger({ serialNumber: 'SN-USED', partNumber: 'HYD-VALVE-44', issueKey: 'REP-1', receiptHash: 'h', recordedAt: '2026-12-01T00:00:00.000Z' });
    jira.permissions['REP'] = ['BROWSE_PROJECTS'];
    const before = store.size;
    const res: any = await simulateGate(
      { partNumber: 'HYD-VALVE-44', serialNumber: 'SN-USED', supplierId: 'SUP-OEM-01', lotExpiryDate: '2026-12-31', evaluationDate: '2027-01-15' },
      { principal: { accountId: 'acct-buyer' } }
    );
    expect(res.verdict).toBe('PART_REJECTED');
    expect(res.failures.map((f: any) => f.code).sort()).toEqual(['DUPLICATE_SERIAL', 'EXPIRED_PART_LOT']);
    expect(res.failures.find((f: any) => f.code === 'DUPLICATE_SERIAL').message).toContain('REP-1');
    expect(store.size).toBe(before);
  });

  it('accepts a clean part and ignores sign-off rules', async () => {
    const res: any = await simulateGate(
      { partNumber: 'HYD-VALVE-44', serialNumber: 'SN-NEW', supplierId: 'SUP-OEM-01' },
      { principal: { accountId: 'acct-buyer' } }
    );
    expect(res.verdict).toBe('PART_ACCEPTABLE');
    expect(res.failures).toEqual([]);
  });

  it('does not reveal issue keys from projects the caller cannot browse', async () => {
    await lockSerialInLedger({ serialNumber: 'SN-SECRET', partNumber: 'HYD-VALVE-44', issueKey: 'SEC-7', receiptHash: 'h', recordedAt: '2026-12-01T00:00:00.000Z' });
    const res: any = await simulateGate(
      { partNumber: 'HYD-VALVE-44', serialNumber: 'SN-SECRET', supplierId: 'SUP-OEM-01' },
      { principal: { accountId: 'acct-buyer' } }
    );
    const dup = res.failures.find((f: any) => f.code === 'DUPLICATE_SERIAL');
    expect(dup.message).not.toContain('SEC-7');
    expect(dup.meta).toBeUndefined();
  });
});

describe('MCP: get-receipt-proof', () => {
  async function chainOf(n: number): Promise<ChainedReceipt[]> {
    const out: ChainedReceipt[] = [];
    for (let i = 1; i <= n; i++) out.push(await appendChainedReceipt(generateReceipt(payload(`REP-${i}`, `SN-${i}`))));
    return out;
  }

  it('exports a proof that discloses only hashes of other repairs and verifies offline', async () => {
    await chainOf(4);
    jira.permissions['REP-2'] = ['BROWSE_PROJECTS'];
    const res: any = await getReceiptProof({ issueKey: 'REP-2' });

    expect(res.found).toBe(true);
    expect(res.verification.valid).toBe(true);
    expect(res.proof.subsequentLinks).toHaveLength(2);
    expect(res.proofJson).not.toContain('SN-3');
    expect(res.proofJson).not.toContain('REP-4');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'partgate-proof-'));
    const good = path.join(dir, 'proof.json');
    fs.writeFileSync(good, res.proofJson);
    expect(execFileSync('node', ['scripts/verify-pack.mjs', good], { encoding: 'utf8' })).toContain('STATUS: VALID');

    const forged = JSON.parse(res.proofJson);
    forged.receipt.payload.supplierId = 'SUP-BAD-99';
    const bad = path.join(dir, 'forged.json');
    fs.writeFileSync(bad, JSON.stringify(forged));
    let failed = false;
    try {
      execFileSync('node', ['scripts/verify-pack.mjs', bad], { stdio: 'pipe' });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('detects a removed link and refuses issues the caller cannot see', async () => {
    const chain = await chainOf(3);
    const proof = buildReceiptProof(chain, 'REP-1')!;
    proof.subsequentLinks.splice(0, 1);
    expect(verifyReceiptProof(proof).valid).toBe(false);

    const denied: any = await getReceiptProof({ issueKey: 'REP-1' });
    expect(denied.code).toBe('PERMISSION_DENIED');
  });
});

describe('Teamwork Graph: goal owners', () => {
  const setup = async () => {
    jira.permissions['REP'] = ['BROWSE_PROJECTS', 'ADMINISTER_PROJECTS'];
    jira.issues['REP-7'] = { id: '20007', projectId: '10000' };
    jira.graph.jiraWorkItemGoals = [
      [{ __typename: 'AtlassianGoal', id: 'g1', key: 'FLEET-1', name: 'Fleet readiness', archived: false, owner: { __typename: 'AtlassianUser', id: 'ari:cloud:identity::user/acct-vp' } }],
    ];
    await savePartClaim({ issueKey: 'REP-7', partNumber: 'P', serialNumber: 'SN-7', supplierId: 'SUP-OEM-01', batchCode: 'BATCH-X', installerAccountId: 'acct-tech', evaluatedAt: '2026-12-09T12:00:00.000Z' });
  };
  const ctx = { accountId: 'acct-admin', cloudId: CLOUD, extension: { project: { key: 'REP', id: '10000' } } };
  const target = { targetType: 'BATCH', targetValue: 'BATCH-X', reason: 'AD-1' };

  it('returns goal owners and @mentions them once per recall', async () => {
    await setup();
    const goals = await (fleet as any).getGoalsAtRisk({ payload: target, context: ctx });
    expect(goals.goals[0].ownerAccountId).toBe('acct-vp');

    const first = await (fleet as any).notifyGoalOwners({ payload: target, context: ctx });
    expect(first.notified).toEqual([{ issueKey: 'REP-7', ownerAccountIds: ['acct-vp'] }]);
    const post = jira.calls.find((c) => c.method === 'POST' && c.path.includes('/REP-7/comment'));
    expect(post?.actor).toBe('user');
    expect(JSON.stringify(post?.body)).toContain('"id":"acct-vp"');

    const second = await (fleet as any).notifyGoalOwners({ payload: target, context: ctx });
    expect(second.notified).toEqual([]);
    expect(second.skipped).toEqual(['REP-7']);
  });

  it('falls back without owners when the schema rejects the owner field', async () => {
    await setup();
    jira.graphErrors.jiraWorkItemGoals = ['Cannot query field "owner" on type "AtlassianGoal"'];
    const goals = await (fleet as any).getGoalsAtRisk({ payload: target, context: ctx });
    expect(goals.goals[0].name).toBe('Fleet readiness');
  });

  it('requires project admin to notify', async () => {
    await setup();
    jira.permissions['REP'] = ['BROWSE_PROJECTS'];
    const res = await (fleet as any).notifyGoalOwners({ payload: target, context: ctx });
    expect(res.error).toContain('administrators');
  });
});
