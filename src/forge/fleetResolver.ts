import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { evaluatePartGate, normalizeCode } from '../core/gate';
import {
  appendToReceiptChain,
  buildAuditEvidencePack,
  generateReceipt,
  verifyReceiptChain,
} from '../core/receipt';
import { computeRecallBlastRadius } from '../core/recall';
import type { ChainedReceipt } from '../core/types';
import { seedChampionshipDemo } from './seeder';
import {
  getAllPartClaims,
  getGateContext,
  getQuarantinedBatches,
  getReceiptChain,
  getSerialLedger,
  getStoredReceipt,
  getSuppliers,
  saveSuppliers,
  setBatchQuarantine,
} from './storage';

const resolver = new Resolver();

resolver.define('getFleetDashboard', async ({ context }) => {
  const projectKey = String(context?.extension?.project?.key ?? 'REP');
  const [gateContext, claims, receiptChain] = await Promise.all([
    getGateContext(),
    getAllPartClaims(),
    getReceiptChain(),
  ]);

  const now = new Date().toISOString();
  const repairs = await Promise.all(
    claims.map(async (claim) => {
      const [evaluation, receipt] = await Promise.all([
        Promise.resolve(evaluatePartGate({ ...claim, evaluatedAt: now }, gateContext)),
        getStoredReceipt(claim.issueKey),
      ]);
      return {
        issueKey: claim.issueKey,
        partNumber: normalizeCode(claim.partNumber),
        serialNumber: normalizeCode(claim.serialNumber),
        supplierId: normalizeCode(claim.supplierId),
        batchCode: normalizeCode(claim.batchCode ?? 'N/A'),
        lotExpiryDate: claim.lotExpiryDate ?? '',
        allowed: evaluation.allowed,
        failureCodes: evaluation.failures.map((f) => f.code),
        receiptHash: receipt?.sha256 ?? null,
      };
    })
  );

  repairs.sort((a, b) => a.issueKey.localeCompare(b.issueKey));

  const suppliers = Object.values(gateContext.suppliers);
  const batches = Object.values(gateContext.quarantinedBatches ?? {});
  const chainVerification = verifyReceiptChain(receiptChain);

  const activeBatch = batches.find((b) => b.status === 'QUARANTINED') ?? null;
  const activeBlastRadius = activeBatch
    ? computeRecallBlastRadius(
        { type: 'BATCH', value: activeBatch.batchCode, reason: activeBatch.reason },
        claims,
        gateContext.serialLedger
      )
    : null;

  return {
    projectKey,
    kpis: {
      totalTrackedRepairs: repairs.length,
      verifiedLedgerCount: Object.keys(gateContext.serialLedger).length,
      activeBlockedCount: repairs.filter((r) => !r.allowed).length,
      quarantinedSuppliersCount: suppliers.filter((s) => s.status !== 'APPROVED').length,
      quarantinedBatchesCount: batches.filter((b) => b.status === 'QUARANTINED').length,
    },
    chainVerification,
    activeBlastRadius,
    suppliers,
    batches,
    repairs,
    receiptChainCount: receiptChain.length,
  };
});

resolver.define('seedDemoData', async ({ context }) => {
  const projectKey = String(context?.extension?.project?.key ?? 'REP');
  return seedChampionshipDemo(projectKey);
});

resolver.define('runRecallAnalysis', async ({ payload }) => {
  const targetType = payload?.targetType === 'SUPPLIER' ? 'SUPPLIER' : 'BATCH';
  const targetValue = normalizeCode(String(payload?.targetValue ?? ''));
  const reason =
    String(payload?.reason ?? '').trim() ||
    `Emergency ${targetType.toLowerCase()} recall quarantine`;
  const enforceQuarantine = Boolean(payload?.enforceQuarantine);

  if (!targetValue) {
    return {
      error: 'Enter a Supplier ID (e.g., SUP-OEM-01) or Batch Code (e.g., BATCH-2026-Q4).',
    };
  }

  if (enforceQuarantine) {
    if (targetType === 'BATCH') {
      await setBatchQuarantine({
        batchCode: targetValue,
        status: 'QUARANTINED',
        reason,
        quarantinedAt: new Date().toISOString(),
      });
    } else {
      const suppliers = await getSuppliers();
      const existing = suppliers[targetValue];
      suppliers[targetValue] = {
        supplierId: targetValue,
        name: existing?.name ?? `Quarantined Supplier ${targetValue}`,
        status: 'FLAGGED',
        reason,
      };
      await saveSuppliers(suppliers);
    }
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
    enforced: enforceQuarantine,
    blastRadius,
  };
});

resolver.define('clearBatchQuarantine', async ({ payload }) => {
  const batchCode = normalizeCode(String(payload?.batchCode ?? ''));
  if (!batchCode) {
    return { error: 'batchCode is required.' };
  }
  const existing = (await getQuarantinedBatches())[batchCode];
  await setBatchQuarantine({
    batchCode,
    supplierId: existing?.supplierId,
    status: 'CLEARED',
    reason: 'Cleared by compliance admin in Fleet Command',
    quarantinedAt: existing?.quarantinedAt ?? new Date().toISOString(),
  });
  return { cleared: true, batchCode };
});

resolver.define('broadcastRecallNotice', async ({ payload }) => {
  const targetType = payload?.targetType === 'SUPPLIER' ? 'SUPPLIER' : 'BATCH';
  const targetValue = normalizeCode(String(payload?.targetValue ?? ''));
  const reason = String(payload?.reason ?? '').trim() || 'Active PartGate recall directive';

  if (!targetValue) {
    return { notifiedKeys: [], errors: ['targetValue is required.'] };
  }

  const [claims, serialLedger] = await Promise.all([
    getAllPartClaims(),
    getSerialLedger(),
  ]);
  const blast = computeRecallBlastRadius(
    { type: targetType, value: targetValue, reason },
    claims,
    serialLedger
  );

  const openItems = blast.impactedItems
    .filter((i) => i.state === 'OPEN_STAGED')
    .slice(0, 10);

  const notifiedKeys: string[] = [];
  const errors: string[] = [];

  for (const item of openItems) {
    const res = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${item.issueKey}/comment`, {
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
                    text: `PartGate Fleet Quarantine Notice (${targetType}: ${targetValue}): `,
                    marks: [{ type: 'strong' }],
                  },
                  {
                    type: 'text',
                    text: `Halt installation of ${item.partNumber} (${item.serialNumber}). Reason: ${reason}. Closure is now hard-blocked until replacement stock from an approved, non-quarantined lot is logged.`,
                  },
                ],
              },
            ],
          },
        }),
      });

    if (res.ok) {
      notifiedKeys.push(item.issueKey);
    } else {
      const detail = await res.text();
      errors.push(`${item.issueKey}: HTTP ${res.status} ${detail.slice(0, 100)}`);
    }
  }

  return { notifiedKeys, errors };
});

resolver.define('spawnRecallTickets', async ({ payload, context }) => {
  const projectKey = normalizeCode(
    String(payload?.projectKey ?? context?.extension?.project?.key ?? 'REP')
  );
  const targetType = payload?.targetType === 'SUPPLIER' ? 'SUPPLIER' : 'BATCH';
  const targetValue = normalizeCode(String(payload?.targetValue ?? ''));
  const reason = String(payload?.reason ?? '').trim() || 'Active PartGate recall directive';

  if (!targetValue) {
    return { createdKeys: [], errors: ['targetValue is required to spawn recall tickets.'] };
  }

  const [claims, serialLedger] = await Promise.all([
    getAllPartClaims(),
    getSerialLedger(),
  ]);

  const blast = computeRecallBlastRadius(
    { type: targetType, value: targetValue, reason },
    claims,
    serialLedger
  );

  const targets =
    blast.closedFieldRecallsCount > 0
      ? blast.impactedItems.filter((i) => i.state === 'CLOSED_VERIFIED').slice(0, 5)
      : blast.impactedItems.slice(0, 5);

  const createdKeys: string[] = [];
  const errors: string[] = [];

  for (const item of targets) {
    const summary = `[RECALL ACTION] Inspect ${item.serialNumber} (${item.partNumber}) from ${item.issueKey}`;
    const body = {
      fields: {
        project: { key: projectKey },
        summary,
        issuetype: { name: 'Task' },
        description: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: `PartGate Recall Remediation (${targetType}: ${targetValue})`,
                  marks: [{ type: 'strong' }],
                },
              ],
            },
            {
              type: 'paragraph',
              content: [
                {
                  type: 'text',
                  text: `Source Ticket: ${item.issueKey} | Part: ${item.partNumber} | Serial: ${item.serialNumber} | Supplier: ${item.supplierId} | Batch: ${item.batchCode} | Severity: ${item.severity} | Reason: ${reason}${
                    item.receiptHash ? ` | Verified Receipt SHA-256: ${item.receiptHash}` : ''
                  }`,
                },
              ],
            },
          ],
        },
      },
    };

    const res = await api.asApp().requestJira(route`/rest/api/3/issue`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (res.ok) {
      const created = (await res.json()) as { key?: string };
      if (created.key) {
        createdKeys.push(created.key);
        try {
          await api.asApp().requestJira(route`/rest/api/3/issueLink`, {
            method: 'POST',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              type: { name: 'Relates' },
              inwardIssue: { key: created.key },
              outwardIssue: { key: item.issueKey },
            }),
          });
        } catch {
          // Non-fatal if site uses custom link types
        }
      }
    } else {
      const detail = await res.text();
      errors.push(`${item.issueKey}: HTTP ${res.status} ${detail.slice(0, 120)}`);
    }
  }

  return { createdKeys, errors, scannedCount: targets.length };
});

resolver.define('simulateTamperTest', async () => {
  let chain: ChainedReceipt[] = await getReceiptChain();
  let usedSyntheticSample = false;

  if (chain.length === 0) {
    usedSyntheticSample = true;
    const r1 = generateReceipt({
      version: '1.0',
      issueKey: 'SAMPLE-1',
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-SAMPLE-01',
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q3',
      installerAccountId: 'acct-installer',
      approverAccountId: 'acct-qa-lead',
      evaluatedAt: '2026-12-09T10:00:00.000Z',
    });
    const r2 = generateReceipt({
      version: '1.0',
      issueKey: 'SAMPLE-2',
      partNumber: 'ACT-900',
      serialNumber: 'SN-SAMPLE-02',
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q3',
      installerAccountId: 'acct-installer',
      approverAccountId: 'acct-qa-lead',
      evaluatedAt: '2026-12-09T10:05:00.000Z',
    });
    chain = appendToReceiptChain(appendToReceiptChain([], r1).chain, r2).chain;
  }

  const before = verifyReceiptChain(chain);
  const tampered: ChainedReceipt[] = JSON.parse(JSON.stringify(chain));
  const originalSupplier = tampered[0].payload.supplierId;
  tampered[0].payload.supplierId = 'SUP-TAMPERED-999';
  const after = verifyReceiptChain(tampered);

  return {
    usedSyntheticSample,
    mutatedIssueKey: tampered[0].payload.issueKey,
    mutationDescription: `Changed receipt #1 supplierId from ${originalSupplier} to SUP-TAMPERED-999 (in-memory only; KVS unchanged).`,
    before,
    after,
  };
});

resolver.define('exportAuditPack', async ({ context }) => {
  const projectKey = String(context?.extension?.project?.key ?? 'REP');
  const chain = await getReceiptChain();
  const pack = buildAuditEvidencePack(chain, `Jira Project ${projectKey}`);
  return {
    receiptsCount: pack.receipts.length,
    valid: pack.chainVerification.valid,
    headChainHash: pack.chainVerification.headChainHash,
    json: JSON.stringify(pack, null, 2),
  };
});

export const handler = resolver.getDefinitions();
