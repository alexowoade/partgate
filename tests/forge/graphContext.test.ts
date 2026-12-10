import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', async () => (await import('./mocks')).kvsModule);
vi.mock('@forge/api', async () => (await import('./mocks')).apiModule);
vi.mock('@forge/resolver', async () => ({ default: (await import('./mocks')).MockResolver }));

import { getRepairContext } from '../../src/forge/actions';
import { handler as fleet } from '../../src/forge/fleetResolver';
import {
  accountIdFromUserAri,
  cloudIdFromContext,
  getSuggestedApprovers,
  scanProjectCoverage,
} from '../../src/forge/graphContext';
import { handler as panel } from '../../src/forge/panelResolver';
import { savePartClaim, upsertSupplier } from '../../src/forge/storage';
import { jira, resetMocks } from './mocks';

const CLOUD = '11111111-2222-3333-4444-555555555555';
const user = (id: string) => ({ __typename: 'AtlassianUser', id: `ari:cloud:identity::user/${id}` });

beforeEach(async () => {
  resetMocks();
  await upsertSupplier({ supplierId: 'SUP-OEM-01', name: 'AeroOEM', status: 'APPROVED' });
});

describe('Teamwork Graph helpers', () => {
  it('reads the cloud ID from either context shape', () => {
    expect(cloudIdFromContext({ cloudId: CLOUD })).toBe(CLOUD);
    expect(cloudIdFromContext({ installContext: `ari:cloud:jira::site/${CLOUD}` })).toBe(CLOUD);
    expect(accountIdFromUserAri('ari:cloud:identity::user/712020:abc')).toBe('712020:abc');
  });

  it('suggests team members as approvers, excluding the installer and duplicates', async () => {
    jira.graph.atlassianTeamsBySpace = [[{ __typename: 'AtlassianTeam', id: 'ari:cloud:identity::team/t1', displayName: 'Line QA' }]];
    jira.graph.atlassianTeamMembers = [[user('acct-tech'), user('acct-qa'), user('acct-qa'), user('acct-lead')]];

    const res = await getSuggestedApprovers({ cloudId: CLOUD, projectId: '10000', excludeAccountIds: ['acct-tech'] });

    expect(res.approvers.map((a) => a.accountId)).toEqual(['acct-qa', 'acct-lead']);
    expect(res.approvers[0].teamName).toBe('Line QA');
    const teamsCall = jira.graphCalls.find((c) => c.operationName === 'partgate_projectTeams');
    expect(teamsCall?.variables.spaceAri).toBe(`ari:cloud:jira:${CLOUD}:project/10000`);
  });

  it('retries without the team name when the schema rejects that field', async () => {
    jira.graphErrors.atlassianTeamsBySpace = ['Cannot query field "displayName" on type "AtlassianTeam"'];
    jira.graph.atlassianTeamsBySpace = [[{ __typename: 'AtlassianTeam', id: 'ari:cloud:identity::team/t1' }]];
    jira.graph.atlassianTeamMembers = [[user('acct-qa')]];

    const res = await getSuggestedApprovers({ cloudId: CLOUD, projectId: '10000', excludeAccountIds: [] });
    expect(res.approvers).toEqual([{ accountId: 'acct-qa', teamName: 'Project team' }]);
    expect(jira.graphCalls.filter((c) => c.operationName === 'partgate_projectTeams')).toHaveLength(2);
  });

  it('finds untracked repairs whose text mentions parts, across pages', async () => {
    jira.graph.jiraSpaceWorkItems = [
      [
        { __typename: 'JiraWorkItem', key: 'REP-1', summary: 'Tracked valve swap S/N: SN-1', description: '' },
        { __typename: 'JiraWorkItem', key: 'REP-2', summary: 'Pump replaced', description: 'S/N: SN-777 Supplier: SUP-OEM-01', status: { name: 'In Progress' } },
      ],
      [
        { __typename: 'JiraWorkItem', key: 'REP-3', summary: 'Update onboarding docs', description: 'No parts here' },
        { __typename: 'JiraWorkItem', key: 'REP-4', summary: '[RECALL ACTION] Inspect SN-9', description: '' },
      ],
    ];

    const res = await scanProjectCoverage({
      cloudId: CLOUD,
      projectId: '10000',
      claimedIssueKeys: new Set(['REP-1']),
      isRecallTicket: () => false,
    });

    expect(res.scanned).toBe(4);
    expect(res.tracked).toBe(1);
    expect(res.gaps.map((g) => g.issueKey)).toEqual(['REP-2']);
    expect(res.gaps[0].serialNumber).toBe('SN-777');
  });
});

describe('Teamwork Graph in resolvers and tools', () => {
  it('get-repair-context returns goals at risk and candidates, never the installer', async () => {
    jira.permissions['REP-5'] = ['BROWSE_PROJECTS'];
    jira.issues['REP-5'] = { id: '20005', projectId: '10000', summary: 'Valve swap' };
    jira.graph.jiraWorkItemGoals = [
      [
        { __typename: 'AtlassianGoal', id: 'g1', key: 'FLEET-1', name: 'Fleet airworthiness Q1', url: 'https://home/g1', archived: false },
        { __typename: 'AtlassianGoal', id: 'g2', key: 'OLD-1', name: 'Archived', archived: true },
      ],
    ];
    jira.graph.atlassianTeamsBySpace = [[{ __typename: 'AtlassianTeam', id: 'team-1', displayName: 'QA' }]];
    jira.graph.atlassianTeamMembers = [[user('acct-tech'), user('acct-qa')]];
    await savePartClaim({
      issueKey: 'REP-5',
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-5',
      supplierId: 'SUP-OEM-01',
      installerAccountId: 'acct-tech',
      evaluatedAt: '2026-12-09T12:00:00.000Z',
    });

    const res: any = await getRepairContext(
      { issueKey: 'REP-5' },
      { principal: { accountId: 'acct-viewer' }, installContext: `ari:cloud:jira::site/${CLOUD}` }
    );

    expect(res.allowed).toBe(false);
    expect(res.failureCodes).toContain('MISSING_SECOND_APPROVER');
    expect(res.goalsAtRisk.map((g: any) => g.name)).toEqual(['Fleet airworthiness Q1']);
    expect(res.suggestedApprovers.map((a: any) => a.accountId)).toEqual(['acct-qa']);
    const goalsCall = jira.graphCalls.find((c) => c.operationName === 'partgate_workItemGoals');
    expect(goalsCall?.variables.id).toBe(`ari:cloud:jira:${CLOUD}:issue/20005`);
  });

  it('get-repair-context refuses issues the caller cannot see', async () => {
    const res: any = await getRepairContext({ issueKey: 'SEC-1' }, { principal: { accountId: 'x' }, cloudId: CLOUD });
    expect(res.code).toBe('PERMISSION_DENIED');
    expect(jira.graphCalls).toHaveLength(0);
  });

  it('requestSignOff @mentions the chosen person as the caller and refuses the installer', async () => {
    jira.permissions['REP-6'] = ['ADD_COMMENTS'];
    await savePartClaim({
      issueKey: 'REP-6',
      partNumber: 'P-1',
      serialNumber: 'SN-6',
      supplierId: 'SUP-OEM-01',
      installerAccountId: 'acct-tech',
      evaluatedAt: '2026-12-09T12:00:00.000Z',
    });
    const call = (accountId: string) =>
      (panel as any).requestSignOff({
        payload: { accountId },
        context: { accountId: 'acct-tech', extension: { issue: { key: 'REP-6' } } },
      });

    expect((await call('acct-tech')).error).toContain('installer');
    expect((await call('acct-qa')).requested).toBe(true);

    const post = jira.calls.find((c) => c.method === 'POST' && c.path.includes('/REP-6/comment'));
    expect(post?.actor).toBe('user');
    expect(JSON.stringify(post?.body)).toContain('"type":"mention"');
    expect(JSON.stringify(post?.body)).toContain('acct-qa');
  });

  it('Fleet Command lists goals at risk for a recall, only for visible repairs', async () => {
    jira.permissions['REP'] = ['BROWSE_PROJECTS'];
    jira.issues['REP-7'] = { id: '20007', projectId: '10000' };
    jira.graph.jiraWorkItemGoals = [[{ __typename: 'AtlassianGoal', id: 'g1', key: 'FLEET-1', name: 'Fleet readiness', archived: false }]];
    for (const key of ['REP-7', 'SEC-7']) {
      await savePartClaim({
        issueKey: key,
        partNumber: 'P',
        serialNumber: `SN-${key}`,
        supplierId: 'SUP-OEM-01',
        batchCode: 'BATCH-X',
        installerAccountId: 'acct-tech',
        evaluatedAt: '2026-12-09T12:00:00.000Z',
      });
    }

    const res = await (fleet as any).getGoalsAtRisk({
      payload: { targetType: 'BATCH', targetValue: 'BATCH-X' },
      context: { accountId: 'acct-admin', cloudId: CLOUD, extension: { project: { key: 'REP', id: '10000' } } },
    });

    expect(res.scanned).toBe(1);
    expect(res.goals).toEqual([expect.objectContaining({ name: 'Fleet readiness', issueKeys: ['REP-7'] })]);
  });
});
