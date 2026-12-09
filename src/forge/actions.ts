import api, { route } from '@forge/api';
import { evaluatePartGate, normalizeCode } from '../core/gate';
import { verifyReceiptChain } from '../core/receipt';
import { computeRecallBlastRadius } from '../core/recall';
import type { PartClaim } from '../core/types';
import {
  getAllPartClaims,
  getGateContext,
  getPartClaim,
  getReceiptChain,
  getSerialLedger,
  getStoredReceipt,
  savePartClaim,
} from './storage';
import { auditUserRepairGraph, isNeedsAuthError } from './teamworkGraph';

interface ActionPayload {
  [key: string]: unknown;
}

interface ActionContext {
  accountId?: string;
}

export async function checkPartGate(payload: ActionPayload) {
  const issueKey = normalizeCode(String(payload?.issueKey ?? ''));
  if (!issueKey) {
    return { allowed: false, error: 'issueKey is required.' };
  }

  const [claim, context, storedReceipt] = await Promise.all([
    getPartClaim(issueKey),
    getGateContext(),
    getStoredReceipt(issueKey),
  ]);

  if (!claim) {
    return {
      issueKey,
      allowed: false,
      status: 'NO_CLAIM_LOGGED',
      message: 'No part claim is staged for this issue yet.',
      storedReceipt: null,
    };
  }

  const evaluation = evaluatePartGate(
    { ...claim, evaluatedAt: new Date().toISOString() },
    context
  );

  return {
    issueKey,
    allowed: evaluation.allowed,
    failures: evaluation.failures,
    claim,
    storedReceipt,
    policyNote:
      'Deterministic workflow enforcement only. Rovo and MCP tools cannot approve or bypass blocks.',
  };
}

export async function getSupplierHistory(payload: ActionPayload, context?: ActionContext) {
  const supplierId = normalizeCode(String(payload?.supplierId ?? ''));
  if (!supplierId) {
    return { error: 'supplierId is required.' };
  }

  const [gateContext, claims] = await Promise.all([
    getGateContext(),
    getAllPartClaims(),
  ]);

  const supplier = gateContext.suppliers[supplierId] ?? null;
  const blast = computeRecallBlastRadius(
    { type: 'SUPPLIER', value: supplierId, reason: 'Supplier exposure lookup' },
    claims,
    gateContext.serialLedger
  );

  let graphAudit: unknown = null;
  try {
    graphAudit = await auditUserRepairGraph({
      accountId: context?.accountId,
      filterSupplierId: supplierId,
    });
  } catch (err) {
    if (isNeedsAuthError(err)) throw err;
    graphAudit = { error: err instanceof Error ? err.message : String(err) };
  }

  return {
    supplierId,
    registered: Boolean(supplier),
    supplier,
    fleetExposure: blast,
    teamworkGraphExposure: graphAudit,
  };
}

export async function auditRepairGraph(payload: ActionPayload, context?: ActionContext) {
  const supplierId = payload?.supplierId ? normalizeCode(String(payload.supplierId)) : undefined;
  return auditUserRepairGraph({
    accountId: context?.accountId,
    filterSupplierId: supplierId,
  });
}

export async function stagePartClaim(payload: ActionPayload, context?: ActionContext) {
  const issueKey = normalizeCode(String(payload?.issueKey ?? ''));
  const partNumber = normalizeCode(String(payload?.partNumber ?? ''));
  const serialNumber = normalizeCode(String(payload?.serialNumber ?? ''));
  const supplierId = normalizeCode(String(payload?.supplierId ?? ''));
  const batchCode = normalizeCode(String(payload?.batchCode ?? 'N/A'));
  const lotExpiryDate = payload?.lotExpiryDate
    ? String(payload.lotExpiryDate).trim()
    : undefined;

  if (!issueKey || !partNumber || !serialNumber || !supplierId) {
    return {
      staged: false,
      error: 'issueKey, partNumber, serialNumber, and supplierId are required.',
    };
  }

  const existing = await getPartClaim(issueKey);
  const claim: PartClaim = {
    issueKey,
    partNumber,
    serialNumber,
    supplierId,
    batchCode,
    ...(lotExpiryDate ? { lotExpiryDate } : {}),
    installerAccountId:
      existing?.installerAccountId || context?.accountId || 'rovo-staged-installer',
    // Strictly preserve existing human sign-off; AI/MCP can NEVER inject or forge approverAccountId
    approverAccountId: existing?.approverAccountId,
    evaluatedAt: new Date().toISOString(),
  };

  await savePartClaim(claim);
  const gateContext = await getGateContext();
  const evaluation = evaluatePartGate(claim, gateContext);

  return {
    staged: true,
    claim,
    evaluation,
    policyNote:
      'Claim staged for human inspection. A second human user must sign off in the PartGate panel before closing.',
  };
}

export async function draftEscalation(payload: ActionPayload) {
  const issueKey = normalizeCode(String(payload?.issueKey ?? ''));
  const summary = String(payload?.summary ?? '').trim();

  if (!issueKey || !summary) {
    return { posted: false, error: 'issueKey and summary are required.' };
  }

  const res = await api
    .asApp()
    .requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        body: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: 'PartGate Advisory Escalation (Second-Person Review Required): ',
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
      }),
    });

  if (!res.ok) {
    const detail = await res.text();
    return { posted: false, error: `Jira comment failed (${res.status}): ${detail.slice(0, 120)}` };
  }

  return { posted: true, issueKey };
}

/**
 * v3 Action (Rovo + MCP): Read-only recall blast-radius engine for any BATCH or SUPPLIER.
 */
export async function previewRecallBlastRadius(payload: ActionPayload) {
  const targetType =
    String(payload?.targetType ?? 'BATCH').toUpperCase() === 'SUPPLIER'
      ? 'SUPPLIER'
      : 'BATCH';
  const targetValue = normalizeCode(String(payload?.targetValue ?? ''));
  const reason =
    String(payload?.reason ?? '').trim() || 'Recall blast-radius investigation';

  if (!targetValue) {
    return { error: 'targetValue (e.g., BATCH-2026-Q4 or SUP-BAD-99) is required.' };
  }

  const [claims, serialLedger] = await Promise.all([
    getAllPartClaims(),
    getSerialLedger(),
  ]);

  const blastRadius = computeRecallBlastRadius(
    { type: targetType, value: targetValue, reason },
    claims,
    serialLedger
  );

  return {
    readOnly: true,
    blastRadius,
    recommendedAction:
      blastRadius.closedFieldRecallsCount > 0
        ? 'Open PartGate Fleet Command to enforce quarantine and auto-spawn linked [RECALL ACTION] Jira remediation tickets.'
        : 'Open PartGate Fleet Command to enforce quarantine if you want to hard-block impacted open repairs.',
  };
}

/**
 * v3 Action (Rovo + MCP): Verifies the full append-only SHA-256 cryptographic receipt ledger.
 */
export async function verifyReceiptChainAction() {
  const chain = await getReceiptChain();
  const verification = verifyReceiptChain(chain);
  return {
    status: verification.valid ? 'VALID' : 'TAMPER_DETECTED',
    receiptsChecked: verification.length,
    headChainHash: verification.headChainHash,
    brokenAtSequence: verification.brokenAtSequence ?? null,
    errors: verification.errors,
    offlineVerifierCommand: 'node scripts/verify-pack.mjs audit-pack.json',
  };
}
