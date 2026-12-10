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
    const [suppliers, ledger, batches, chain, settings] = await Promise.all([
      getSuppliers(),
      getSerialLedger(),
      getQuarantinedBatches(),
      getReceiptChain(),
      getSettings(),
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
    };
  })
);

resolver.define('saveSettings', async ({ payload }) =>
  adminOnly(async () => {
    const group = clampText(payload?.approverGroupName, 255);
    const rawKeys = String(payload?.monitoredProjectKeys ?? '')
      .split(/[\s,]+/)
      .filter(Boolean);
    const keys: string[] = [];
    for (const raw of rawKeys) {
      const key = normalizeProjectKey(raw);
      if (!key) return { error: `"${raw.slice(0, 20)}" is not a valid project key.` };
      if (!keys.includes(key)) keys.push(key);
    }
    const settings: AppSettings = {
      ...(group ? { approverGroupName: group } : {}),
      ...(keys.length > 0 ? { monitoredProjectKeys: keys } : {}),
    };
    await saveSettings(settings);
    return { saved: true, settings };
  })
);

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
    return { saved: true, supplier };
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
