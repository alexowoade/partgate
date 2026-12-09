import Resolver from '@forge/resolver';
import { evaluatePartGate } from '../core/gate';
import { verifyReceipt } from '../core/receipt';
import type { PartClaim } from '../core/types';
import {
  getGateContext,
  getPartClaim,
  getStoredReceipt,
  savePartClaim,
} from './storage';
import { auditUserRepairGraph } from './teamworkGraph';

const resolver = new Resolver();

resolver.define('getGateState', async ({ context }) => {
  const issueKey = String(context.extension.issue.key);
  const [claim, gateContext, storedReceipt] = await Promise.all([
    getPartClaim(issueKey),
    getGateContext(),
    getStoredReceipt(issueKey),
  ]);

  const evaluation = claim
    ? evaluatePartGate({ ...claim, evaluatedAt: new Date().toISOString() }, gateContext)
    : null;

  return {
    issueKey,
    currentUserAccountId: context.accountId ?? '',
    claim,
    evaluation,
    storedReceipt,
    suppliers: Object.values(gateContext.suppliers),
  };
});

resolver.define('getGraphAudit', async ({ context }) => {
  return auditUserRepairGraph({ accountId: context.accountId ?? undefined });
});

resolver.define('saveClaim', async ({ payload, context }) => {
  const issueKey = String(context.extension.issue.key);
  const existing = await getPartClaim(issueKey);
  const lotExpiryDate = String(payload.lotExpiryDate ?? '').trim() || undefined;

  const claim: PartClaim = {
    issueKey,
    partNumber: String(payload.partNumber ?? ''),
    serialNumber: String(payload.serialNumber ?? ''),
    supplierId: String(payload.supplierId ?? ''),
    batchCode: String(payload.batchCode ?? ''),
    ...(lotExpiryDate ? { lotExpiryDate } : {}),
    installerAccountId:
      existing?.installerAccountId || String(context.accountId ?? 'unknown-installer'),
    approverAccountId: existing?.approverAccountId,
    evaluatedAt: new Date().toISOString(),
  };

  await savePartClaim(claim);
  const gateContext = await getGateContext();
  const evaluation = evaluatePartGate(claim, gateContext);

  return { claim, evaluation };
});

resolver.define('signOffClaim', async ({ context }) => {
  const issueKey = String(context.extension.issue.key);
  const existing = await getPartClaim(issueKey);
  if (!existing) {
    return { error: 'Save a part claim before signing off.' };
  }

  const updated: PartClaim = {
    ...existing,
    approverAccountId: String(context.accountId ?? ''),
    evaluatedAt: new Date().toISOString(),
  };

  await savePartClaim(updated);
  const gateContext = await getGateContext();
  const evaluation = evaluatePartGate(updated, gateContext);

  return { claim: updated, evaluation };
});

resolver.define('verifyStoredReceipt', async ({ context }) => {
  const issueKey = String(context.extension.issue.key);
  const receipt = await getStoredReceipt(issueKey);
  if (!receipt) {
    return { valid: false, message: 'No receipt recorded for this issue yet.' };
  }
  const valid = verifyReceipt(receipt);
  return {
    valid,
    sha256: receipt.sha256,
    message: valid
      ? 'SHA-256 digest matches canonical payload.'
      : 'WARNING: Receipt payload does not match stored SHA-256 digest.',
  };
});

export const handler = resolver.getDefinitions();
