import { getSitePublicKeyInfo } from './signingKey';
import Resolver from '@forge/resolver';
import { applyApproval, claimContentChanged, isApprovalCurrent } from '../core/approval';
import { evaluatePartGate } from '../core/gate';
import { buildReceiptProof, verifyReceipt, verifyReceiptProof } from '../core/receipt';
import type { PartClaim } from '../core/types';
import { normalizeIssueKey, validateClaimInput } from '../core/validation';
import {
  authorizeApprover,
  errorMessage,
  PermissionDeniedError,
  requireIssuePermissions,
  resolveCallerAccountId,
} from './authz';
import {
  getGateContext,
  getPartClaim,
  getRecallTicket,
  getDraft,
  deleteDraft,
  getReceiptChain,
  getSettings,
  getStoredReceipt,
  savePartClaim,
} from './storage';
import { auditUserRepairGraph, isNeedsAuthError } from './teamworkGraph';
import { cloudIdFromContext, getLinkedGoals, getSuggestedApprovers } from './graphContext';
import { addComment, doc } from './jira';

const resolver = new Resolver();

function issueKeyFrom(context: any): string {
  const key = normalizeIssueKey(context?.extension?.issue?.key);
  if (!key) throw new Error('PartGate panel could not read the issue key from its context.');
  return key;
}

async function hasEditPermission(issueKey: string): Promise<boolean> {
  try {
    await requireIssuePermissions(issueKey, ['EDIT_ISSUES']);
    return true;
  } catch (err) {
    if (err instanceof PermissionDeniedError) return false;
    throw err;
  }
}

async function handled<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (err) {
    if (isNeedsAuthError(err)) throw err;
    if (!(err instanceof PermissionDeniedError)) console.error(`[PartGate panel] ${errorMessage(err)}`);
    return { error: errorMessage(err) };
  }
}

resolver.define('getGateState', async ({ context }) =>
  handled(async () => {
    const issueKey = issueKeyFrom(context);
    const callerAccountId = await resolveCallerAccountId(context);
    const [claim, gateContext, storedReceipt, settings, recallTicket, canEdit, draft] = await Promise.all([
      getPartClaim(issueKey),
      getGateContext(),
      getStoredReceipt(issueKey),
      getSettings(),
      getRecallTicket(issueKey),
      hasEditPermission(issueKey),
      getDraft(issueKey),
    ]);

    const evaluation = claim
      ? evaluatePartGate({ ...claim, evaluatedAt: new Date().toISOString() }, gateContext)
      : null;

    let canSignOff = false;
    let signOffBlockedReason: string | null = null;
    if (!claim) {
      signOffBlockedReason = 'Log the part details first.';
    } else if (claim.installerAccountId === callerAccountId) {
      signOffBlockedReason =
        'You logged these part details, so you are the installer of record. A different person must sign off.';
    } else if (claim.approverAccountId === callerAccountId && isApprovalCurrent(claim)) {
      signOffBlockedReason = 'You already signed off on these exact part details.';
    } else {
      const authz = await authorizeApprover(issueKey, settings);
      canSignOff = authz.ok;
      signOffBlockedReason = authz.ok ? null : authz.reason ?? 'You are not authorized to sign off.';
    }

    return {
      issueKey,
      currentUserAccountId: callerAccountId,
      claim,
      evaluation,
      storedReceipt,
      approvalCurrent: claim ? isApprovalCurrent(claim) : false,
      // A sign-off recorded before approvals were bound to part details (pre-v4) has no digest.
      legacyApproval: Boolean(claim?.approverAccountId && !claim.approvedClaimDigest),
      draft,
      recallTicket,
      approverGroupName: settings.approverGroupName ?? null,
      permissions: { canEdit, canSignOff, signOffBlockedReason },
      suppliers: Object.values(gateContext.suppliers).map((s) => ({
        supplierId: s.supplierId,
        name: s.name,
        status: s.status,
      })),
    };
  })
);

resolver.define('getGraphAudit', async ({ context }) =>
  handled(async () =>
    auditUserRepairGraph({ accountId: await resolveCallerAccountId(context) })
  )
);

/** Teamwork Graph context for this repair: candidate approvers from linked teams, and linked goals. */
resolver.define('getRepairContext', async ({ context }) =>
  handled(async () => {
    const issueKey = issueKeyFrom(context);
    const cloudId = cloudIdFromContext(context);
    const issueId = String((context as any)?.extension?.issue?.id ?? '');
    const projectId = String((context as any)?.extension?.project?.id ?? '');
    if (!cloudId || !issueId || !projectId) {
      return { approvers: [], goals: [], teamCount: 0, errors: ['Issue context is incomplete; graph lookups skipped.'] };
    }

    const [callerAccountId, claim] = await Promise.all([
      resolveCallerAccountId(context),
      getPartClaim(issueKey),
    ]);
    const [suggested, linked] = await Promise.all([
      getSuggestedApprovers({
        cloudId,
        projectId,
        excludeAccountIds: [claim?.installerAccountId ?? '', callerAccountId],
      }),
      getLinkedGoals({ cloudId, issueId }),
    ]);

    return {
      approvers: suggested.approvers,
      teamCount: suggested.teamCount,
      goals: linked.goals,
      errors: Array.from(new Set([...suggested.errors, ...linked.errors])),
    };
  })
);

/** Asks a specific person to perform the second-person inspection, via an @mention comment posted as the caller. */
resolver.define('requestSignOff', async ({ payload, context }) =>
  handled(async () => {
    const issueKey = issueKeyFrom(context);
    const approverAccountId = String(payload?.accountId ?? '').trim();
    if (!/^[A-Za-z0-9:_-]{1,128}$/.test(approverAccountId)) {
      return { error: 'Choose a valid person to ask.' };
    }
    await requireIssuePermissions(issueKey, ['ADD_COMMENTS']);
    const claim = await getPartClaim(issueKey);
    if (!claim) return { error: 'Log the part details before requesting a sign-off.' };
    if (approverAccountId === claim.installerAccountId) {
      return { error: 'That person is the installer of record and cannot sign off.' };
    }

    const result = await addComment(
      'user',
      issueKey,
      doc({
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: approverAccountId } },
          {
            type: 'text',
            text: ` please inspect the replacement part (${claim.partNumber}, serial ${claim.serialNumber}, supplier ${claim.supplierId}) and sign off in the PartGate Verification panel if it is correct.`,
          },
        ],
      })
    );
    if (!result.ok) return { error: `Could not post the request: ${result.error}` };
    return { requested: true };
  })
);

/** The human save path, shared by "Save changes" and "Confirm draft". */
async function saveClaimAsCaller(issueKey: string, fields: unknown, context: unknown) {
  const input = validateClaimInput((fields ?? {}) as Record<string, unknown>);
  if (!input.ok) return { errors: input.errors };

  await requireIssuePermissions(issueKey, ['EDIT_ISSUES']);
  const callerAccountId = await resolveCallerAccountId(context);
  const existing = await getPartClaim(issueKey);

  const draft: PartClaim = {
    issueKey,
    ...input.value,
    installerAccountId: existing?.installerAccountId || callerAccountId,
    evaluatedAt: new Date().toISOString(),
  };
  // Whoever changes the part details becomes the installer of record.
  if (!existing || claimContentChanged(existing, draft)) {
    draft.installerAccountId = callerAccountId;
  }

  const { claim, approvalCleared } = await savePartClaim(draft);
  const evaluation = evaluatePartGate(claim, await getGateContext());
  return { claim, evaluation, approvalCleared };
}

resolver.define('saveClaim', async ({ payload, context }) =>
  handled(async () => saveClaimAsCaller(issueKeyFrom(context), payload, context))
);

/**
 * A person confirms (optionally after editing) the AI-suggested draft. This is the only way a draft
 * becomes a claim, and it goes through exactly the same path as a manual save.
 */
resolver.define('confirmDraft', async ({ payload, context }) =>
  handled(async () => {
    const issueKey = issueKeyFrom(context);
    const draft = await getDraft(issueKey);
    if (!draft) return { error: 'There is no pending draft for this ticket.' };
    const fields = {
      partNumber: payload?.partNumber ?? draft.partNumber,
      serialNumber: payload?.serialNumber ?? draft.serialNumber,
      supplierId: payload?.supplierId ?? draft.supplierId ?? '',
      batchCode: payload?.batchCode ?? draft.batchCode ?? '',
      lotExpiryDate: payload?.lotExpiryDate ?? draft.lotExpiryDate ?? '',
    };
    const result = await saveClaimAsCaller(issueKey, fields, context);
    if ('claim' in result) await deleteDraft(issueKey);
    return result;
  })
);

/** Discards the draft. The logged claim and its sign-off are not touched. */
resolver.define('discardDraft', async ({ context }) =>
  handled(async () => {
    const issueKey = issueKeyFrom(context);
    await requireIssuePermissions(issueKey, ['EDIT_ISSUES']);
    await deleteDraft(issueKey);
    return { discarded: true };
  })
);

resolver.define('signOffClaim', async ({ payload, context }) =>
  handled(async () => {
    const issueKey = issueKeyFrom(context);
    const callerAccountId = await resolveCallerAccountId(context);
    const [existing, settings] = await Promise.all([getPartClaim(issueKey), getSettings()]);

    if (!existing) return { error: 'Save a part claim before signing off.' };

    // The approver signs what they saw. Reject if the claim changed after the panel loaded.
    const reviewed = payload?.reviewedClaim as PartClaim | undefined;
    if (!reviewed || claimContentChanged(existing, { ...reviewed, issueKey })) {
      return {
        error: 'The part details changed while you were reviewing them. Reload the panel and inspect them again.',
      };
    }

    if (existing.installerAccountId === callerAccountId) {
      return {
        error:
          'SELF_APPROVAL_FORBIDDEN: you are the installer of record for these part details. A different person must sign off.',
      };
    }

    const authz = await authorizeApprover(issueKey, settings);
    if (!authz.ok) return { error: authz.reason ?? 'You are not authorized to sign off.' };

    const approved = applyApproval(existing, callerAccountId, authz.basis);
    const { claim } = await savePartClaim(approved, { allowApproval: true });
    const evaluation = evaluatePartGate(
      { ...claim, evaluatedAt: new Date().toISOString() },
      await getGateContext()
    );
    return { claim, evaluation };
  })
);

resolver.define('exportReceiptProof', async ({ context }) =>
  handled(async () => {
    const issueKey = issueKeyFrom(context);
    const [chain, signer] = await Promise.all([getReceiptChain(), getSitePublicKeyInfo()]);
    const proof = buildReceiptProof(chain, issueKey, `PartGate receipt proof for ${issueKey}`, undefined, signer);
    if (!proof) return { error: 'This repair has no verified receipt yet.' };
    return { verification: verifyReceiptProof(proof), json: JSON.stringify(proof, null, 2) };
  })
);

resolver.define('verifyStoredReceipt', async ({ context }) =>
  handled(async () => {
    const issueKey = issueKeyFrom(context);
    const receipt = await getStoredReceipt(issueKey);
    if (!receipt) {
      return { valid: false, message: 'No receipt recorded for this issue yet.' };
    }
    const valid = verifyReceipt(receipt);
    return {
      valid,
      sha256: receipt.sha256,
      message: valid
        ? 'SHA-256 digest matches the canonical receipt payload.'
        : 'WARNING: the receipt payload does not match its stored SHA-256 digest.',
    };
  })
);

export const handler = resolver.getDefinitions();
