import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@forge/kvs', async () => (await import('./mocks')).kvsModule);
vi.mock('@forge/api', async () => (await import('./mocks')).apiModule);
vi.mock('@forge/resolver', async () => ({ default: (await import('./mocks')).MockResolver }));

import { evaluatePartGate } from '../../src/core/gate';
import { verifyReceiptChain } from '../../src/core/receipt';
import { handler as panel } from '../../src/forge/panelResolver';
import { seedDemo } from '../../src/forge/seeder';
import { getGateContext, getPartClaim, getReceiptChain } from '../../src/forge/storage';
import { run as validate } from '../../src/forge/validator';
import { jira, resetMocks } from './mocks';

const JUDGE = 'acct-judge';

const codesFor = async (issueKey: string) => {
  const claim = await getPartClaim(issueKey);
  const res = evaluatePartGate({ ...claim!, evaluatedAt: '2026-12-09T12:00:00.000Z' }, await getGateContext());
  return res.failures.map((f) => f.code).sort();
};

beforeEach(() => resetMocks());

describe('Guided demo scenario', () => {
  it('creates five real issues whose gate results match the walkthrough', async () => {
    const summary = await seedDemo({ projectKey: 'rep', callerAccountId: JUDGE });
    expect(summary.seeded).toBe(true);
    expect(summary.errors).toEqual([]);
    const [verified, reused, greyMarket, awaiting, selfTrap] = summary.createdIssues.map((i) => i.key);

    expect(await codesFor(verified)).toEqual([]);
    expect(await codesFor(reused)).toEqual(['DUPLICATE_SERIAL', 'MISSING_SECOND_APPROVER']);
    expect(await codesFor(greyMarket)).toEqual(['EXPIRED_PART_LOT', 'FLAGGED_SUPPLIER', 'MISSING_SECOND_APPROVER']);
    expect(await codesFor(awaiting)).toEqual(['MISSING_SECOND_APPROVER']);
    expect(await codesFor(selfTrap)).toEqual(['MISSING_SECOND_APPROVER']);

    const chain = await getReceiptChain();
    expect(chain).toHaveLength(1);
    expect(verifyReceiptChain(chain).valid).toBe(true);
    expect(summary.receiptMintedFor).toBe(verified);
  });

  it('lets a single judge complete the happy path and hits the four-eyes trap', async () => {
    const summary = await seedDemo({ projectKey: 'REP', callerAccountId: JUDGE });
    const awaiting = summary.createdIssues[3].key;
    const selfTrap = summary.createdIssues[4].key;
    jira.permissions[awaiting] = ['TRANSITION_ISSUES'];
    jira.permissions[selfTrap] = ['TRANSITION_ISSUES'];
    jira.accountId = JUDGE;

    const call = async (issueKey: string) =>
      (panel as any).signOffClaim({
        payload: { reviewedClaim: await getPartClaim(issueKey) },
        context: { accountId: JUDGE, extension: { issue: { key: issueKey } } },
      });

    const trap = await call(selfTrap);
    expect(trap.error).toContain('SELF_APPROVAL_FORBIDDEN');

    const ok = await call(awaiting);
    expect(ok.evaluation.allowed).toBe(true);
    expect((await validate({ issue: { key: awaiting } })).result).toBe(true);
    expect(await getReceiptChain()).toHaveLength(2);
  });

  it('can run twice without serial collisions', async () => {
    const first = await seedDemo({ projectKey: 'REP', callerAccountId: JUDGE });
    const second = await seedDemo({ projectKey: 'REP', callerAccountId: JUDGE });
    expect(second.seeded).toBe(true);
    expect(await codesFor(second.createdIssues[0].key)).toEqual([]);
    expect(first.createdIssues[0].key).not.toBe(second.createdIssues[0].key);
  });
});
