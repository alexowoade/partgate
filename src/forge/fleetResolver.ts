import { getSitePublicKeyInfo } from './signingKey';
import Resolver from '@forge/resolver';
import { evaluatePartGate, normalizeBatchCode, normalizeCode } from '../core/gate';
import {
  appendToReceiptChain,
  buildAuditEvidencePack,
  generateReceipt,
  verifyReceiptChain,
} from '../core/receipt';
import { computeRecallBlastRadius } from '../core/recall';
import type { ChainedReceipt, RecallBlastRadius } from '../core/types';
import {
  clampText,
  MAX_REASON_LENGTH,
  normalizeIdentifier,
  normalizeProjectKey,
} from '../core/validation';
import {
  canAdministerProject,
  errorMessage,
  filterBrowsableIssueKeys,
  PermissionDeniedError,
  requireProjectAdmin,
  resolveCallerAccountId,
} from './authz';
import { addComment, createIssue, doc, linkRelates, paragraph, resolveIssueType, strong } from './jira';
import { cloudIdFromContext, getGoalsAtRisk, scanProjectCoverage } from './graphContext';
import { syncRecallAdvisory } from './graphConnector';
import { seedDemo } from './seeder';
import {
  getAllPartClaims,
  getGateContext,
  getQuarantinedBatches,
  getReceiptChain,
  getRecallTicketKeys,
  getGoalNotifyMarker,
  saveGoalNotifyMarker,
  getSerialLedger,
  getStoredReceipt,
  getSuppliers,
  markRecallTicket,
  setBatchQuarantine,
  upsertSupplier,
} from './storage';
import { isNeedsAuthError } from './teamworkGraph';

const resolver = new Resolver();

const MAX_BROADCAST = 10;
const MAX_SPAWN = 5;

function projectKeyFrom(context: any): string {
  const key = normalizeProjectKey(context?.extension?.project?.key);
  if (!key) throw new Error('Fleet Command could not read the project key from its context.');
  return key;
}

async function handled<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn();
  } catch (err) {
    if (isNeedsAuthError(err)) throw err;
    if (!(err instanceof PermissionDeniedError)) console.error(`[PartGate fleet] ${errorMessage(err)}`);
    return { error: errorMessage(err) };
  }
}

function parseTarget(payload: any): { targetType: 'BATCH' | 'SUPPLIER'; targetValue: string; reason: string } {
  const targetType = payload?.targetType === 'SUPPLIER' ? 'SUPPLIER' : 'BATCH';
  const targetValue = normalizeIdentifier(payload?.targetValue);
  if (!targetValue) {
    throw new Error('Enter a valid Batch Code (e.g. BATCH-2026-Q4) or Supplier ID (e.g. SUP-BAD-99).');
  }
  const reason =
    clampText(payload?.reason, MAX_REASON_LENGTH) || `Emergency ${targetType.toLowerCase()} recall quarantine`;
  return { targetType, targetValue, reason };
}

/** Blast radius limited to projects the caller can browse. */
async function visibleBlastRadius(
  targetType: 'BATCH' | 'SUPPLIER',
  targetValue: string,
  reason: string
): Promise<RecallBlastRadius & { hiddenImpactedCount: number }> {
  const [claims, serialLedger] = await Promise.all([getAllPartClaims(), getSerialLedger()]);
  const blast = computeRecallBlastRadius({ type: targetType, value: targetValue, reason }, claims, serialLedger);
  const { visible, hiddenCount } = await filterBrowsableIssueKeys(blast.impactedItems.map((i) => i.issueKey));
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

resolver.define('getFleetDashboard', async ({ context }) =>
  handled(async () => {
    const projectKey = projectKeyFrom(context);
    const [gateContext, allClaims, receiptChain, canAdminister] = await Promise.all([
      getGateContext(),
      getAllPartClaims(),
      getReceiptChain(),
      canAdministerProject(projectKey),
    ]);

    const { visible, hiddenCount } = await filterBrowsableIssueKeys(allClaims.map((c) => c.issueKey));
    const claims = allClaims.filter((c) => visible.has(normalizeCode(c.issueKey)));

    const now = new Date().toISOString();
    const receipts = await Promise.all(claims.map((c) => getStoredReceipt(c.issueKey)));
    const repairs = claims
      .map((claim, idx) => {
        const evaluation = evaluatePartGate({ ...claim, evaluatedAt: now }, gateContext);
        return {
          issueKey: normalizeCode(claim.issueKey),
          partNumber: normalizeCode(claim.partNumber),
          serialNumber: normalizeCode(claim.serialNumber),
          supplierId: normalizeCode(claim.supplierId),
          batchCode: normalizeBatchCode(claim.batchCode),
          lotExpiryDate: claim.lotExpiryDate ?? '',
          allowed: evaluation.allowed,
          failureCodes: evaluation.failures.map((f) => f.code),
          receiptHash: receipts[idx]?.sha256 ?? null,
        };
      })
      .sort((a, b) => a.issueKey.localeCompare(b.issueKey, undefined, { numeric: true }));

    // Count each blocker code once per repair for the chart.
    const blockerCounts: Record<string, number> = {};
    for (const r of repairs) {
      for (const code of new Set(r.failureCodes)) {
        blockerCounts[code] = (blockerCounts[code] ?? 0) + 1;
      }
    }

    const suppliers = Object.values(gateContext.suppliers);
    const batches = Object.values(gateContext.quarantinedBatches ?? {});
    const chainVerification = verifyReceiptChain(receiptChain);
    const activeBatch = batches.find((b) => b.status === 'QUARANTINED') ?? null;
    const activeBlastRadius = activeBatch
      ? await visibleBlastRadius('BATCH', activeBatch.batchCode, activeBatch.reason)
      : null;

    return {
      projectKey,
      canAdminister,
      hiddenRepairsCount: hiddenCount,
      kpis: {
        totalTrackedRepairs: repairs.length,
        readyToCloseCount: repairs.filter((r) => r.allowed).length,
        verifiedLedgerCount: Object.keys(gateContext.serialLedger).length,
        activeBlockedCount: repairs.filter((r) => !r.allowed).length,
        quarantinedSuppliersCount: suppliers.filter((s) => s.status !== 'APPROVED').length,
        quarantinedBatchesCount: batches.filter((b) => b.status === 'QUARANTINED').length,
      },
      blockerChart: Object.entries(blockerCounts)
        .map(([code, count]) => ({ code, count }))
        .sort((a, b) => b.count - a.count),
      chainVerification,
      activeBlastRadius,
      suppliers,
      batches,
      repairs,
      receiptChainCount: receiptChain.length,
    };
  })
);

resolver.define('seedDemoData', async ({ context }) =>
  handled(async () => {
    const projectKey = projectKeyFrom(context);
    await requireProjectAdmin(projectKey);
    return seedDemo({ projectKey, callerAccountId: await resolveCallerAccountId(context) });
  })
);

resolver.define('runRecallAnalysis', async ({ payload, context }) =>
  handled(async () => {
    const projectKey = projectKeyFrom(context);
    const { targetType, targetValue, reason } = parseTarget(payload);
    const enforceQuarantine = payload?.enforceQuarantine === true;

    if (enforceQuarantine) {
      await requireProjectAdmin(projectKey);
      if (targetType === 'BATCH') {
        await setBatchQuarantine({
          batchCode: targetValue,
          status: 'QUARANTINED',
          reason,
          quarantinedAt: new Date().toISOString(),
        });
      } else {
        const existing = (await getSuppliers())[targetValue];
        await upsertSupplier({
          supplierId: targetValue,
          name: existing?.name ?? `Quarantined supplier ${targetValue}`,
          status: 'FLAGGED',
          reason,
        });
      }
      await syncRecallAdvisory({ type: targetType, value: targetValue });
    }

    return {
      enforced: enforceQuarantine,
      blastRadius: await visibleBlastRadius(targetType, targetValue, reason),
    };
  })
);

resolver.define('clearBatchQuarantine', async ({ payload, context }) =>
  handled(async () => {
    await requireProjectAdmin(projectKeyFrom(context));
    const batchCode = normalizeIdentifier(payload?.batchCode);
    if (!batchCode) return { error: 'A valid batchCode is required.' };
    const existing = (await getQuarantinedBatches())[batchCode];
    const caller = await resolveCallerAccountId(context);
    await setBatchQuarantine({
      batchCode,
      supplierId: existing?.supplierId,
      status: 'CLEARED',
      reason: `Cleared in Fleet Command by ${caller} on ${new Date().toISOString().slice(0, 10)}`,
      quarantinedAt: existing?.quarantinedAt ?? new Date().toISOString(),
    });
    await syncRecallAdvisory({ type: 'BATCH', value: batchCode });
    return { cleared: true, batchCode };
  })
);

resolver.define('broadcastRecallNotice', async ({ payload, context }) =>
  handled(async () => {
    await requireProjectAdmin(projectKeyFrom(context));
    const { targetType, targetValue, reason } = parseTarget(payload);
    const blast = await visibleBlastRadius(targetType, targetValue, reason);
    const openItems = blast.impactedItems.filter((i) => i.state === 'OPEN_STAGED').slice(0, MAX_BROADCAST);

    const notifiedKeys: string[] = [];
    const errors: string[] = [];
    for (const item of openItems) {
      // Posted as the user who issued the recall, so the notice is attributable.
      const res = await addComment(
        'user',
        item.issueKey,
        doc(
          paragraph(
            strong(`PartGate fleet quarantine notice (${targetType} ${targetValue}): `),
            `Halt installation of ${item.partNumber} (${item.serialNumber}). Reason: ${reason}. Closing this repair is hard-blocked until replacement stock from an approved, non-quarantined lot is logged.`
          )
        )
      );
      if (res.ok) notifiedKeys.push(item.issueKey);
      else errors.push(`${item.issueKey}: ${res.error}`);
    }
    return { notifiedKeys, errors };
  })
);

resolver.define('spawnRecallTickets', async ({ payload, context }) =>
  handled(async () => {
    const projectKey = projectKeyFrom(context);
    await requireProjectAdmin(projectKey);
    const { targetType, targetValue, reason } = parseTarget(payload);
    const caller = await resolveCallerAccountId(context);

    const blast = await visibleBlastRadius(targetType, targetValue, reason);
    const targets =
      blast.closedFieldRecallsCount > 0
        ? blast.impactedItems.filter((i) => i.state === 'CLOSED_VERIFIED').slice(0, MAX_SPAWN)
        : blast.impactedItems.slice(0, MAX_SPAWN);

    const issueType = await resolveIssueType('user', projectKey);
    const createdKeys: string[] = [];
    const errors: string[] = [];

    for (const item of targets) {
      try {
        const key = await createIssue(
          'user',
          projectKey,
          issueType.id,
          `[RECALL ACTION] Inspect ${item.serialNumber} (${item.partNumber}) from ${item.issueKey}`,
          doc(
            paragraph(strong(`PartGate recall remediation (${targetType} ${targetValue})`)),
            paragraph(
              `Source ticket ${item.issueKey} | Part ${item.partNumber} | Serial ${item.serialNumber} | Supplier ${item.supplierId} | Batch ${item.batchCode} | Severity ${item.severity} | Reason: ${reason}${
                item.receiptHash ? ` | Verified receipt SHA-256 ${item.receiptHash}` : ''
              }`
            )
          )
        );
        await markRecallTicket({
          issueKey: key,
          sourceIssueKey: item.issueKey,
          targetType,
          targetValue,
          createdAt: new Date().toISOString(),
          createdByAccountId: caller,
        });
        createdKeys.push(key);
        if (!(await linkRelates('user', key, item.issueKey))) {
          errors.push(`${key}: created, but linking to ${item.issueKey} failed (no "Relates" link type?).`);
        }
      } catch (err) {
        errors.push(`${item.issueKey}: ${errorMessage(err)}`);
      }
    }

    return { createdKeys, errors, scannedCount: targets.length };
  })
);

resolver.define('getCoverageGaps', async ({ context }) =>
  handled(async () => {
    const cloudId = cloudIdFromContext(context);
    const projectId = String((context as any)?.extension?.project?.id ?? '');
    if (!cloudId || !projectId) return { error: 'Project context is incomplete; the graph scan was skipped.' };
    const [claims, recallKeys] = await Promise.all([getAllPartClaims(), getRecallTicketKeys()]);
    return scanProjectCoverage({
      cloudId,
      projectId,
      claimedIssueKeys: new Set(claims.map((c) => normalizeCode(c.issueKey))),
      isRecallTicket: (key) => recallKeys.has(key),
    });
  })
);

resolver.define('getGoalsAtRisk', async ({ payload, context }) =>
  handled(async () => {
    const cloudId = cloudIdFromContext(context);
    if (!cloudId) return { error: 'Site context is incomplete; the goal lookup was skipped.' };
    const { targetType, targetValue, reason } = parseTarget(payload);
    const blast = await visibleBlastRadius(targetType, targetValue, reason);
    return getGoalsAtRisk({ cloudId, issueKeys: blast.impactedItems.map((i) => i.issueKey), limit: 10 });
  })
);

resolver.define('notifyGoalOwners', async ({ payload, context }) =>
  handled(async () => {
    await requireProjectAdmin(projectKeyFrom(context));
    const cloudId = cloudIdFromContext(context);
    if (!cloudId) return { error: 'Site context is incomplete; the goal lookup was skipped.' };
    const { targetType, targetValue, reason } = parseTarget(payload);
    const blast = await visibleBlastRadius(targetType, targetValue, reason);
    const { goals } = await getGoalsAtRisk({ cloudId, issueKeys: blast.impactedItems.map((i) => i.issueKey), limit: 10 });

    // One comment per impacted repair, @mentioning the owners of the goals linked to that repair.
    const ownersByIssue = new Map<string, Map<string, string[]>>();
    for (const goal of goals) {
      if (!goal.ownerAccountId) continue;
      for (const issueKey of goal.issueKeys) {
        const owners = ownersByIssue.get(issueKey) ?? new Map<string, string[]>();
        owners.set(goal.ownerAccountId, [...(owners.get(goal.ownerAccountId) ?? []), goal.key || goal.name]);
        ownersByIssue.set(issueKey, owners);
      }
    }

    const notified: Array<{ issueKey: string; ownerAccountIds: string[] }> = [];
    const skipped: string[] = [];
    const errors: string[] = [];
    for (const [issueKey, owners] of ownersByIssue) {
      const marker = `${targetType}:${targetValue}:${Array.from(owners.keys()).sort().join(',')}`;
      if ((await getGoalNotifyMarker(issueKey)) === marker) {
        skipped.push(issueKey);
        continue;
      }
      const content: unknown[] = [{ type: 'text', text: 'PartGate recall alert for goal owners: ', marks: [{ type: 'strong' }] }];
      for (const [ownerAccountId, goalKeys] of owners) {
        content.push({ type: 'mention', attrs: { id: ownerAccountId } }, { type: 'text', text: ` (${goalKeys.join(', ')}) ` });
      }
      content.push({
        type: 'text',
        text: `this repair is impacted by the ${targetType.toLowerCase()} recall of ${targetValue} (${reason}), so the linked goal is at risk.`,
      });
      const res = await addComment('user', issueKey, doc({ type: 'paragraph', content }));
      if (res.ok) {
        await saveGoalNotifyMarker(issueKey, marker);
        notified.push({ issueKey, ownerAccountIds: Array.from(owners.keys()) });
      } else {
        errors.push(`${issueKey}: ${res.error}`);
      }
    }

    const goalsWithoutOwner = goals.filter((g) => !g.ownerAccountId).map((g) => g.key || g.name);
    return { notified, skipped, goalsWithoutOwner, errors };
  })
);

resolver.define('simulateTamperTest', async () =>
  handled(async () => {
    let chain: ChainedReceipt[] = await getReceiptChain();
    let usedSyntheticSample = false;

    if (chain.length === 0) {
      usedSyntheticSample = true;
      const sample = (issueKey: string, serialNumber: string, evaluatedAt: string) =>
        generateReceipt({
          version: '1.0',
          issueKey,
          partNumber: 'HYD-VALVE-44',
          serialNumber,
          supplierId: 'SUP-OEM-01',
          batchCode: 'BATCH-2026-Q3',
          installerAccountId: 'acct-installer',
          approverAccountId: 'acct-qa-lead',
          evaluatedAt,
        });
      chain = appendToReceiptChain(
        appendToReceiptChain([], sample('SAMPLE-1', 'SN-SAMPLE-01', '2026-12-09T10:00:00.000Z')).chain,
        sample('SAMPLE-2', 'SN-SAMPLE-02', '2026-12-09T10:05:00.000Z')
      ).chain;
    }

    const before = verifyReceiptChain(chain);
    const tampered: ChainedReceipt[] = JSON.parse(JSON.stringify(chain));
    const originalSupplier = tampered[0].payload.supplierId;
    tampered[0].payload.supplierId = 'SUP-TAMPERED-999';
    const after = verifyReceiptChain(tampered);

    return {
      usedSyntheticSample,
      mutatedIssueKey: tampered[0].payload.issueKey,
      mutationDescription: `Changed receipt #1 supplierId from ${originalSupplier} to SUP-TAMPERED-999 in memory only. Stored data is untouched.`,
      before,
      after,
    };
  })
);

resolver.define('exportAuditPack', async ({ context }) =>
  handled(async () => {
    const projectKey = projectKeyFrom(context);
    await requireProjectAdmin(projectKey);
    const [chain, signer] = await Promise.all([getReceiptChain(), getSitePublicKeyInfo()]);
    const pack = buildAuditEvidencePack(chain, `Exported from Jira project ${projectKey}`, undefined, signer);
    return {
      receiptsCount: pack.receipts.length,
      valid: pack.chainVerification.valid,
      headChainHash: pack.chainVerification.headChainHash,
      json: JSON.stringify(pack, null, 2),
    };
  })
);

export const handler = resolver.getDefinitions();
