import { getSitePublicKeyInfo } from './signingKey';
import { draftMatchesClaim, validateDraftInput, type PartClaimDraft } from '../core/draft';
import { evaluatePartGate, isValidIsoDate } from '../core/gate';
import { buildReceiptProof, verifyReceiptChain, verifyReceiptProof } from '../core/receipt';
import { computeRecallBlastRadius } from '../core/recall';
import { simulatePartCheck } from '../core/simulate';
import type { RecallBlastRadius } from '../core/types';
import {
  clampText,
  MAX_ESCALATION_SUMMARY,
  MAX_REASON_LENGTH,
  normalizeIdentifier,
  normalizeIssueKey,
  validateClaimInput,
} from '../core/validation';
import {
  errorMessage,
  filterBrowsableIssueKeys,
  PermissionDeniedError,
  requireIssuePermissions,
  resolveCallerAccountId,
} from './authz';
import { addComment, doc, paragraph, strong } from './jira';
import { cloudIdFromContext, fetchIssueRef, getLinkedGoals, getSuggestedApprovers } from './graphContext';
import {
  getAllPartClaims,
  getGateContext,
  getPartClaim,
  getReceiptChain,
  getSerialLedger,
  getStoredReceipt,
  saveDraft,
} from './storage';
import { auditUserRepairGraph, isNeedsAuthError } from './teamworkGraph';

/*
 * Rovo agent actions, also exposed as MCP tools.
 *
 * Trust model: inputs come from an LLM and are treated as untrusted. Identity is read from the
 * invocation context, never from inputs. Every issue-scoped action checks the caller's Jira
 * permissions with asUser before reading or writing app storage, and no action can write
 * approval fields.
 */

interface ActionPayload {
  [key: string]: unknown;
  context?: { jira?: { issueKey?: string | number } };
}

const POLICY_NOTE =
  'Deterministic workflow enforcement. Rovo and MCP tools can investigate and stage claims but cannot approve, sign off, or bypass the validator.';

/** Uses the issue key input when valid, otherwise the issue the user is viewing. */
function resolveIssueKey(payload: ActionPayload): string | null {
  return (
    normalizeIssueKey(payload?.issueKey) ??
    normalizeIssueKey(payload?.context?.jira?.issueKey)
  );
}

async function guarded<T>(fn: () => Promise<T>): Promise<T | { error: string; code: string }> {
  try {
    return await fn();
  } catch (err) {
    if (isNeedsAuthError(err)) throw err;
    if (err instanceof PermissionDeniedError) {
      return { error: err.message, code: err.code };
    }
    console.error(`[PartGate action] ${errorMessage(err)}`);
    return { error: errorMessage(err), code: 'ACTION_FAILED' };
  }
}

async function scopeBlastRadius(
  blast: RecallBlastRadius
): Promise<RecallBlastRadius & { hiddenImpactedCount: number }> {
  const { visible, hiddenCount } = await filterBrowsableIssueKeys(
    blast.impactedItems.map((i) => i.issueKey)
  );
  const impactedItems = blast.impactedItems.filter((i) => visible.has(i.issueKey));
  const closed = impactedItems.filter((i) => i.state === 'CLOSED_VERIFIED').length;
  return {
    ...blast,
    impactedItems,
    totalImpacted: impactedItems.length,
    closedFieldRecallsCount: closed,
    openBlockedRepairsCount: impactedItems.length - closed,
    hiddenImpactedCount: hiddenCount,
  };
}

export async function checkPartGate(payload: ActionPayload) {
  return guarded(async () => {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) return { allowed: false, error: 'A valid Jira issue key (e.g. REP-12) is required.' };

    await requireIssuePermissions(issueKey, ['BROWSE_PROJECTS']);

    const [claim, context, storedReceipt] = await Promise.all([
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
            code: 'NO_CLAIM_LOGGED',
            message: 'No part claim is staged for this issue yet.',
          },
        ],
        storedReceipt: null,
        policyNote: POLICY_NOTE,
      };
    }

    const evaluation = evaluatePartGate({ ...claim, evaluatedAt: new Date().toISOString() }, context);
    return {
      issueKey,
      allowed: evaluation.allowed,
      failures: evaluation.failures,
      claim,
      storedReceipt,
      policyNote: POLICY_NOTE,
    };
  });
}

export async function getSupplierHistory(payload: ActionPayload, context?: unknown) {
  return guarded(async () => {
    const supplierId = normalizeIdentifier(payload?.supplierId);
    if (!supplierId) return { error: 'A valid supplierId (e.g. SUP-OEM-01) is required.' };

    const [gateContext, claims] = await Promise.all([getGateContext(), getAllPartClaims()]);
    const supplier = gateContext.suppliers[supplierId] ?? null;
    const fleetExposure = await scopeBlastRadius(
      computeRecallBlastRadius(
        { type: 'SUPPLIER', value: supplierId, reason: 'Supplier exposure lookup' },
        claims,
        gateContext.serialLedger
      )
    );

    let teamworkGraphExposure: unknown = null;
    try {
      teamworkGraphExposure = await auditUserRepairGraph({
        accountId: await resolveCallerAccountId(context),
        filterSupplierId: supplierId,
      });
    } catch (err) {
      if (isNeedsAuthError(err)) throw err;
      teamworkGraphExposure = { error: errorMessage(err) };
    }

    return {
      supplierId,
      registered: Boolean(supplier),
      supplier,
      fleetExposure,
      teamworkGraphExposure,
    };
  });
}

export async function auditRepairGraph(payload: ActionPayload, context?: unknown) {
  return guarded(async () => {
    const supplierId = payload?.supplierId ? normalizeIdentifier(payload.supplierId) : undefined;
    if (payload?.supplierId && !supplierId) {
      return { error: 'supplierId has invalid characters.' };
    }
    return auditUserRepairGraph({
      accountId: await resolveCallerAccountId(context),
      filterSupplierId: supplierId ?? undefined,
    });
  });
}

/**
 * Stages AI-read part details (from a photo uploaded in Rovo chat or from pasted notes) as a DRAFT.
 *
 * The draft is stored under its own key and never touches the logged claim, its approval, or the
 * gate: cancelling or ignoring a draft leaves the ticket exactly as it was. A person confirms, edits,
 * or discards it in the PartGate panel; only confirmation writes a claim, through savePartClaim.
 */
export async function stagePartClaim(payload: ActionPayload, context?: unknown) {
  return guarded(async () => {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) return { staged: false, error: 'A valid Jira issue key (e.g. REP-12) is required.' };

    const input = validateDraftInput({
      partNumber: payload?.partNumber,
      serialNumber: payload?.serialNumber,
      supplierId: payload?.supplierId,
      batchCode: payload?.batchCode,
      lotExpiryDate: payload?.lotExpiryDate,
    });
    if (!input.ok) return { staged: false, errors: input.errors };

    await requireIssuePermissions(issueKey, ['BROWSE_PROJECTS', 'EDIT_ISSUES']);
    const callerAccountId = await resolveCallerAccountId(context);
    const existing = await getPartClaim(issueKey);

    if (existing && draftMatchesClaim(input.value, existing)) {
      // Nothing to confirm: the photo or notes agree with what is already logged.
      return {
        staged: false,
        matchesLoggedClaim: true,
        claimUnchanged: true,
        loggedClaim: { partNumber: existing.partNumber, serialNumber: existing.serialNumber, supplierId: existing.supplierId },
        policyNote:
          'The values read match the claim already logged on this ticket. No draft was created and the ticket, including any sign-off, is unchanged.',
      };
    }

    const source = String(payload?.sourceType ?? '').toUpperCase() === 'PHOTO' ? 'ROVO_CHAT_PHOTO' : 'ROVO_CHAT_TEXT';
    const sourceNote = clampText(payload?.sourceNote, 200);
    const draft: PartClaimDraft = {
      issueKey,
      ...input.value,
      source,
      ...(sourceNote ? { sourceNote } : {}),
      suggestedByAccountId: callerAccountId,
      suggestedAt: new Date().toISOString(),
    };
    await saveDraft(draft);

    // Preview of the part rules only, so the agent can warn early. The gate itself still ignores drafts.
    const preview = draft.supplierId
      ? simulatePartCheck(
          {
            partNumber: draft.partNumber,
            serialNumber: draft.serialNumber,
            supplierId: draft.supplierId,
            batchCode: draft.batchCode ?? 'N/A',
            ...(draft.lotExpiryDate ? { lotExpiryDate: draft.lotExpiryDate } : {}),
          },
          await getGateContext(),
          { evaluationDate: new Date().toISOString().slice(0, 10), issueKey, installerAccountId: callerAccountId }
        )
      : null;

    return {
      staged: true,
      draft,
      claimUnchanged: true,
      existingClaimHasSignOff: Boolean(existing?.approverAccountId),
      previewIfConfirmed: preview,
      missingFields: draft.supplierId ? [] : ['supplierId'],
      policyNote:
        'Draft saved for human review. The logged claim and any sign-off are unchanged. The technician must open the PartGate panel on this ticket and confirm, edit, or discard the draft.' +
        (existing?.approverAccountId
          ? ' If they confirm changed details, the existing sign-off no longer covers them and a second person must sign off again.'
          : ''),
    };
  });
}

export async function draftEscalation(payload: ActionPayload) {
  return guarded(async () => {
    const issueKey = resolveIssueKey(payload);
    const summary = clampText(payload?.summary, MAX_ESCALATION_SUMMARY);
    if (!issueKey || !summary) {
      return { posted: false, error: 'A valid issueKey and a non-empty summary are required.' };
    }

    await requireIssuePermissions(issueKey, ['BROWSE_PROJECTS', 'ADD_COMMENTS']);

    // Posted as the calling user so the comment carries their name and Jira's own permission checks apply.
    const result = await addComment(
      'user',
      issueKey,
      doc(
        paragraph(strong('PartGate advisory escalation (second-person review required): '), summary),
        paragraph('Drafted with PartGate Investigator. Advisory only: it does not approve or unblock the repair.')
      )
    );
    if (!result.ok) return { posted: false, error: `Jira comment failed: ${result.error}` };
    return { posted: true, issueKey };
  });
}

/** Read-only recall blast radius for a batch code or supplier, limited to projects the caller can browse. */
export async function previewRecallBlastRadius(payload: ActionPayload) {
  return guarded(async () => {
    const targetType =
      String(payload?.targetType ?? 'BATCH').toUpperCase() === 'SUPPLIER' ? 'SUPPLIER' : 'BATCH';
    const targetValue = normalizeIdentifier(payload?.targetValue);
    const reason = clampText(payload?.reason, MAX_REASON_LENGTH) || 'Recall blast-radius investigation';

    if (!targetValue) {
      return { error: 'A valid targetValue (e.g. BATCH-2026-Q4 or SUP-BAD-99) is required.' };
    }

    const [claims, serialLedger] = await Promise.all([getAllPartClaims(), getSerialLedger()]);
    const blastRadius = await scopeBlastRadius(
      computeRecallBlastRadius({ type: targetType, value: targetValue, reason }, claims, serialLedger)
    );

    return {
      readOnly: true,
      blastRadius,
      recommendedAction:
        blastRadius.closedFieldRecallsCount > 0
          ? 'A project admin can open PartGate Fleet Command to enforce the quarantine and create linked [RECALL ACTION] tickets.'
          : 'A project admin can open PartGate Fleet Command to enforce the quarantine and hard-block the impacted open repairs.',
    };
  });
}

/**
 * Pre-purchase check: would this exact part pass PartGate's part rules? Saves nothing.
 * Duplicate-serial hits in projects the caller cannot browse are reported without naming the issue.
 */
export async function simulateGate(payload: ActionPayload, context?: unknown) {
  return guarded(async () => {
    const input = validateClaimInput({
      partNumber: payload?.partNumber,
      serialNumber: payload?.serialNumber,
      supplierId: payload?.supplierId,
      batchCode: payload?.batchCode,
      lotExpiryDate: payload?.lotExpiryDate,
    });
    if (!input.ok) return { verdict: 'INVALID_INPUT', errors: input.errors };

    const dateText = String(payload?.evaluationDate ?? '').trim();
    const evaluationDate = dateText || new Date().toISOString().slice(0, 10);
    if (!isValidIsoDate(evaluationDate)) {
      return { verdict: 'INVALID_INPUT', errors: ['evaluationDate must be a real date in YYYY-MM-DD format.'] };
    }

    const callerAccountId = await resolveCallerAccountId(context);
    const result = simulatePartCheck(input.value, await getGateContext(), {
      evaluationDate,
      installerAccountId: callerAccountId,
    });

    const duplicateKeys = result.failures
      .filter((f) => f.code === 'DUPLICATE_SERIAL' && f.meta?.existingIssueKey)
      .map((f) => f.meta!.existingIssueKey);
    const { visible } = await filterBrowsableIssueKeys(duplicateKeys);
    const failures = result.failures.map((f) => {
      if (f.code !== 'DUPLICATE_SERIAL' || visible.has(String(f.meta?.existingIssueKey ?? ''))) return f;
      return {
        code: f.code,
        message: `Serial ${input.value.serialNumber} is already installed and verified on another repair in a project you cannot view.`,
      };
    });

    return {
      simulation: true,
      saved: false,
      part: input.value,
      ...result,
      failures,
    };
  });
}

/**
 * Exports a portable, offline-verifiable proof for one repair's receipt. The proof contains that
 * repair's receipt plus only the hash links after it, so no other repair's details are disclosed.
 */
export async function getReceiptProof(payload: ActionPayload) {
  return guarded(async () => {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) return { error: 'A valid Jira issue key (e.g. REP-12) is required.' };

    await requireIssuePermissions(issueKey, ['BROWSE_PROJECTS']);
    const [chain, signer] = await Promise.all([getReceiptChain(), getSitePublicKeyInfo()]);
    const chainCheck = verifyReceiptChain(chain);
    const proof = buildReceiptProof(chain, issueKey, `PartGate receipt proof for ${issueKey}`, undefined, signer);
    if (!proof) {
      return { issueKey, found: false, message: `${issueKey} has no verified receipt yet. It gets one when it passes the close validator.` };
    }
    const verification = verifyReceiptProof(proof);

    return {
      issueKey,
      found: true,
      verification,
      chainIntact: chainCheck.valid,
      proof,
      proofJson: JSON.stringify(proof, null, 2),
      howToVerify:
        'Save proofJson as proof.json and run: node scripts/verify-pack.mjs proof.json --public-key shop.pem. Copy shop.pem (the site Ed25519 public key) from PartGate Admin & Demo. Then compare the chain head with the witness comment on the Jira ticket.',
    };
  });
}

/** Recomputes every payload digest and chain link from GENESIS. */
export async function verifyReceiptChainAction() {
  return guarded(async () => {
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
  });
}

/**
 * Teamwork Graph context for one repair: the gate verdict, people in teams linked to the project
 * who could act as the independent second person, and company goals linked to the work item.
 */
export async function getRepairContext(payload: ActionPayload, context?: unknown) {
  return guarded(async () => {
    const issueKey = resolveIssueKey(payload);
    if (!issueKey) return { error: 'A valid Jira issue key (e.g. REP-12) is required.' };

    await requireIssuePermissions(issueKey, ['BROWSE_PROJECTS']);
    const cloudId = cloudIdFromContext(context) ?? cloudIdFromContext(payload?.context);
    const ref = await fetchIssueRef(issueKey);
    if (!cloudId || !ref) return { error: `Could not resolve ${issueKey} in Teamwork Graph.` };

    const [callerAccountId, claim, gateContext] = await Promise.all([
      resolveCallerAccountId(context),
      getPartClaim(issueKey),
      getGateContext(),
    ]);
    const evaluation = claim
      ? evaluatePartGate({ ...claim, evaluatedAt: new Date().toISOString() }, gateContext)
      : null;

    const [suggested, linked] = await Promise.all([
      getSuggestedApprovers({
        cloudId,
        projectId: ref.projectId,
        excludeAccountIds: [claim?.installerAccountId ?? '', callerAccountId],
      }),
      getLinkedGoals({ cloudId, issueId: ref.issueId }),
    ]);

    return {
      issueKey,
      summary: ref.summary,
      allowed: evaluation?.allowed ?? false,
      failureCodes: evaluation ? evaluation.failures.map((f) => f.code) : ['NO_CLAIM_LOGGED'],
      installerAccountId: claim?.installerAccountId ?? null,
      approverAccountId: claim?.approverAccountId ?? null,
      suggestedApprovers: suggested.approvers,
      linkedTeamsCount: suggested.teamCount,
      goalsAtRisk: evaluation?.allowed ? [] : linked.goals,
      linkedGoals: linked.goals,
      source: 'TEAMWORK_GRAPH',
      notes: [
        ...(suggested.teamCount === 0 ? ['No Atlassian teams are linked to this project in Teamwork Graph.'] : []),
        ...suggested.errors,
        ...linked.errors,
      ],
      policyNote:
        'Suggested approvers are candidates only. A suggested person must still open the PartGate panel and sign off themselves.',
    };
  });
}
