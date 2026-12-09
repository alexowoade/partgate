import api, { route } from '@forge/api';
import { evaluatePartGate, normalizeCode } from '../core/gate';
import type { PartClaim } from '../core/types';
import {
  getGateContext,
  getPartClaim,
  getSerialLedger,
  getStoredReceipt,
  getSuppliers,
  savePartClaim,
} from './storage';
import { auditUserRepairGraph, isNeedsAuthError } from './teamworkGraph';

interface ActionContext {
  principal?: { accountId?: string };
  accountId?: string;
}

export async function checkPartGate(payload: { issueKey: string }) {
  const issueKey = normalizeCode(payload?.issueKey ?? '');
  if (!issueKey) {
    return { allowed: false, error: 'issueKey is required.' };
  }

  const [claim, gateContext, storedReceipt] = await Promise.all([
    getPartClaim(issueKey),
    getGateContext(),
    getStoredReceipt(issueKey),
  ]);

  if (!claim) {
    return {
      issueKey,
      allowed: false,
      failures: [
        {
          code: 'INVALID_CLAIM_FIELDS',
          message: 'No part claim staged on this issue yet.',
        },
      ],
      storedReceiptHash: storedReceipt?.sha256 ?? null,
    };
  }

  const evaluation = evaluatePartGate(
    { ...claim, evaluatedAt: new Date().toISOString() },
    gateContext
  );

  return {
    issueKey,
    allowed: evaluation.allowed,
    failures: evaluation.failures,
    claim,
    storedReceiptHash: storedReceipt?.sha256 ?? null,
  };
}

export async function getSupplierHistory(
  payload: { supplierId: string },
  context?: ActionContext
) {
  const supplierId = normalizeCode(payload?.supplierId ?? '');
  if (!supplierId) {
    return { found: false, error: 'supplierId is required.' };
  }

  const accountId = context?.principal?.accountId || context?.accountId;

  const [suppliers, ledger, graphAudit] = await Promise.all([
    getSuppliers(),
    getSerialLedger(),
    auditUserRepairGraph({ accountId, filterSupplierId: supplierId }).catch((err: unknown) => { if (isNeedsAuthError(err)) throw err; return ({
      userAri: '',
      graphItemsScanned: 0,
      trackedRepairsCount: 0,
      blockedRepairsCount: 0,
      flaggedSupplierIssues: [],
      duplicateSerialIssues: [],
      trackedRepairs: [],
      graphErrors: [err instanceof Error ? err.message : String(err)],
    }); }),
  ]);

  const supplier = suppliers[supplierId] ?? null;

  const ledgerEntries = Object.values(ledger);
  const relatedClaims: Array<{
    issueKey: string;
    partNumber: string;
    serialNumber: string;
    recordedAt: string;
    receiptHash: string;
  }> = [];

  for (const entry of ledgerEntries) {
    const claim = await getPartClaim(entry.issueKey);
    if (claim && normalizeCode(claim.supplierId) === supplierId) {
      relatedClaims.push({
        issueKey: entry.issueKey,
        partNumber: entry.partNumber,
        serialNumber: entry.serialNumber,
        recordedAt: entry.recordedAt,
        receiptHash: entry.receiptHash,
      });
    }
  }

  return {
    supplierId,
    found: Boolean(supplier),
    supplier,
    priorVerifiedRepairsCount: relatedClaims.length,
    priorVerifiedRepairs: relatedClaims,
    teamworkGraphExposure: {
      graphItemsScanned: graphAudit.graphItemsScanned,
      matchingTicketsCount: graphAudit.trackedRepairsCount,
      blockedTicketsCount: graphAudit.blockedRepairsCount,
      matchingTickets: graphAudit.trackedRepairs.map((r) => ({
        issueKey: r.issueKey,
        summary: r.summary,
        statusName: r.statusName,
        serialNumber: r.serialNumber,
        allowed: r.allowed,
        failureCodes: r.failureCodes,
      })),
      graphErrors: graphAudit.graphErrors,
    },
  };
}

export async function auditRepairGraph(
  payload?: { supplierId?: string },
  context?: ActionContext
) {
  const accountId = context?.principal?.accountId || context?.accountId;
  const filterSupplierId = payload?.supplierId ? normalizeCode(payload.supplierId) : undefined;

  return auditUserRepairGraph({ accountId, filterSupplierId });
}

export async function stagePartClaim(
  payload: {
    issueKey: string;
    partNumber: string;
    serialNumber: string;
    supplierId: string;
    batchCode?: string;
  },
  context?: ActionContext
) {
  const issueKey = normalizeCode(payload?.issueKey ?? '');
  if (!issueKey) {
    return { staged: false, error: 'issueKey is required.' };
  }

  const existing = await getPartClaim(issueKey);
  const callerId =
    context?.principal?.accountId ||
    context?.accountId ||
    existing?.installerAccountId ||
    'rovo-staged-unassigned';

  const claim: PartClaim = {
    issueKey,
    partNumber: normalizeCode(payload.partNumber ?? ''),
    serialNumber: normalizeCode(payload.serialNumber ?? ''),
    supplierId: normalizeCode(payload.supplierId ?? ''),
    batchCode: normalizeCode(payload.batchCode ?? 'N/A'),
    installerAccountId: existing?.installerAccountId || callerId,
    approverAccountId: existing?.approverAccountId,
    evaluatedAt: new Date().toISOString(),
  };

  await savePartClaim(claim);
  const gateContext = await getGateContext();
  const evaluation = evaluatePartGate(claim, gateContext);

  return {
    staged: true,
    claim,
    allowed: evaluation.allowed,
    failures: evaluation.failures,
  };
}

export async function draftEscalation(payload: {
  issueKey: string;
  summary: string;
}) {
  const issueKey = normalizeCode(payload?.issueKey ?? '');
  const summary = (payload?.summary ?? '').trim();
  if (!issueKey || !summary) {
    return { posted: false, error: 'issueKey and summary are required.' };
  }

  const body = {
    body: {
      type: 'doc',
      version: 1,
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'PartGate Escalation (Advisory — Human Sign-Off Required): ',
              marks: [{ type: 'strong' }],
            },
            {
              type: 'text',
              text: summary,
            },
          ],
        },
      ],
    },
  };

  const res = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueKey}/comment`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }
  );

  return {
    posted: res.ok,
    status: res.status,
    issueKey,
  };
}
