import { getSitePublicKeyInfo } from './signingKey';
import Resolver from '@forge/resolver';
import { normalizeCode } from '../core/gate';
import { verifyReceiptChain } from '../core/receipt';
import type { AppSettings, SupplierStatus } from '../core/types';
import { clampText, MAX_REASON_LENGTH, normalizeIdentifier, normalizeProjectKey } from '../core/validation';
import {
  errorMessage,
  PermissionDeniedError,
  requireProjectAdmin,
  resolveCallerAccountId,
} from './authz';
import { seedDemo } from './seeder';
import { getConnectorStatus, syncAll, syncRecallAdvisory } from './graphConnector';
import {
  getQuarantinedBatches,
  getReceiptChain,
  getSerialLedger,
  getSettings,
  getSuppliers,
  saveSettings,
  upsertSupplier,
} from './storage';
import { isNeedsAuthError } from './teamworkGraph';

const resolver = new Resolver();
const SUPPLIER_STATUSES: SupplierStatus[] = ['APPROVED', 'FLAGGED', 'SUSPENDED'];

/** The admin page only renders for Jira admins; every resolver re-checks as defence in depth. */
async function adminOnly<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    await requireProjectAdmin(undefined);
    return await fn();
  } catch (err) {
    if (isNeedsAuthError(err)) throw err;
    if (!(err instanceof PermissionDeniedError)) console.error(`[PartGate admin] ${errorMessage(err)}`);
    return { error: errorMessage(err) };
  }
}

resolver.define('getAdminSummary', async () =>
  adminOnly(async () => {
    const [suppliers, ledger, batches, chain, settings, signingKey] = await Promise.all([
      getSuppliers(),
      getSerialLedger(),
      getQuarantinedBatches(),
      getReceiptChain(),
      getSettings(),
      getSitePublicKeyInfo(),
    ]);
    const verification = verifyReceiptChain(chain);
    return {
      supplierCount: Object.keys(suppliers).length,
      ledgerCount: Object.keys(ledger).length,
      quarantinedBatchCount: Object.values(batches).filter((b) => b.status === 'QUARANTINED').length,
      chainLength: verification.length,
      chainValid: verification.valid,
      suppliers: Object.values(suppliers).sort((a, b) => a.supplierId.localeCompare(b.supplierId)),
      settings,
      signingKey,
    };
  })
);

resolver.define('saveSettings', async ({ payload, context }) =>
  adminOnly(async () => {
    const group = clampText(payload?.approverGroupName, 255);
    const parseKeys = (raw: unknown): string[] | { error: string } => {
      const keys: string[] = [];
      for (const part of String(raw ?? '').split(/[\s,]+/).filter(Boolean)) {
        const key = normalizeProjectKey(part);
        if (!key) return { error: `"${part.slice(0, 20)}" is not a valid project key.` };
        if (!keys.includes(key)) keys.push(key);
      }
      return keys;
    };
    const monitored = parseKeys(payload?.monitoredProjectKeys);
    if (!Array.isArray(monitored)) return monitored;
    const publish = parseKeys(payload?.graphPublishProjectKeys);
    if (!Array.isArray(publish)) return publish;

    const previous = await getSettings();
    const acknowledged = payload?.graphPublishAcknowledged === true;
    if (publish.length > 0 && !acknowledged) {
      return {
        error:
          'To publish receipts to Teamwork Graph, confirm that everyone on this site may see them in Rovo Search and Chat.',
      };
    }
    const sameProjects =
      publish.length === (previous.graphPublishProjectKeys ?? []).length &&
      publish.every((k) => (previous.graphPublishProjectKeys ?? []).includes(k));

    const settings: AppSettings = {
      ...(group ? { approverGroupName: group } : {}),
      ...(monitored.length > 0 ? { monitoredProjectKeys: monitored } : {}),
      ...(publish.length > 0
        ? {
            graphPublishProjectKeys: publish,
            graphPublishAcknowledgedBy:
              sameProjects && previous.graphPublishAcknowledgedBy
                ? previous.graphPublishAcknowledgedBy
                : await resolveCallerAccountId(context),
            graphPublishAcknowledgedAt:
              sameProjects && previous.graphPublishAcknowledgedAt
                ? previous.graphPublishAcknowledgedAt
                : new Date().toISOString(),
          }
        : {}),
    };
    await saveSettings(settings);
    // Mirror the change: publish newly opted-in projects, remove opted-out ones.
    const graphSync = await syncAll();
    return { saved: true, settings, graphSync };
  })
);

resolver.define('getConnectorStatus', async () => adminOnly(async () => getConnectorStatus()));

resolver.define('syncGraphConnector', async () => adminOnly(async () => syncAll()));

resolver.define('upsertSupplier', async ({ payload }) =>
  adminOnly(async () => {
    const supplierId = normalizeIdentifier(payload?.supplierId);
    if (!supplierId) return { error: 'Supplier ID may only contain letters, digits, and . _ - / #.' };
    const name = clampText(payload?.name, 120);
    if (!name) return { error: 'Supplier name is required.' };
    const status = normalizeCode(String(payload?.status ?? '')) as SupplierStatus;
    if (!SUPPLIER_STATUSES.includes(status)) return { error: 'Status must be APPROVED, FLAGGED, or SUSPENDED.' };
    const reason = clampText(payload?.reason, MAX_REASON_LENGTH);
    if (status !== 'APPROVED' && !reason) {
      return { error: 'A reason is required when flagging or suspending a supplier.' };
    }
    const supplier = await upsertSupplier({
      supplierId,
      name,
      status,
      ...(reason ? { reason } : {}),
    });
    const graphSync = await syncRecallAdvisory({ type: 'SUPPLIER', value: supplierId });
    return { saved: true, supplier, graphSync };
  })
);

resolver.define('seedDemo', async ({ payload, context }) =>
  adminOnly(async () => {
    const projectKey = normalizeProjectKey(payload?.projectKey);
    if (!projectKey) return { error: 'Enter the key of an existing Jira project (e.g. REP).' };
    return seedDemo({ projectKey, callerAccountId: await resolveCallerAccountId(context) });
  })
);

export const handler = resolver.getDefinitions();
