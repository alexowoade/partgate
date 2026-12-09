import { evaluatePartGate, normalizeCode } from '../core/gate';
import type { PartClaim, SupplierRecord } from '../core/types';
import {
  appendChainedReceipt,
  getGateContext,
  recordSerialInLedger,
  savePartClaim,
  saveSuppliers,
  setBatchQuarantine,
} from './storage';

export interface SeedDemoSummary {
  projectKey: string;
  suppliersSeeded: number;
  repairsSeeded: string[];
  receiptMintedFor: string;
  receiptChainHash: string;
  demoGuide: string[];
}

/**
 * Seeds a complete, judge-ready Aviation MRO compliance scenario in one click:
 * - <P>-1: Verified closed repair with Receipt #1 on BATCH-2026-Q4 (becomes Critical Field Recall on quarantine)
 * - <P>-2: Duplicate serial SN-1001 + missing second-person sign-off (hard blocked)
 * - <P>-3: Flagged supplier SUP-BAD-99 + expired lot 2025-11-30 (hard blocked)
 * - <P>-4: Clean open repair on BATCH-2026-Q4 (becomes Open Blocked Repair on quarantine)
 */
export async function seedChampionshipDemo(rawProjectKey = 'REP'): Promise<SeedDemoSummary> {
  const projectKey = normalizeCode(rawProjectKey || 'REP');
  const now = new Date().toISOString();

  const suppliers: Record<string, SupplierRecord> = {
    'SUP-OEM-01': {
      supplierId: 'SUP-OEM-01',
      name: 'AeroOEM Corp',
      status: 'APPROVED',
    },
    'SUP-MED-02': {
      supplierId: 'SUP-MED-02',
      name: 'PrecisionMed Systems',
      status: 'APPROVED',
    },
    'SUP-BAD-99': {
      supplierId: 'SUP-BAD-99',
      name: 'GreyMarket Parts Co',
      status: 'FLAGGED',
      reason: 'Counterfeit hydraulic seal lot reported — FAA safety bulletin',
    },
  };
  await saveSuppliers(suppliers);

  // Ensure BATCH-2026-Q4 starts CLEARED so judges can watch 1-click quarantine trigger live
  await setBatchQuarantine({
    batchCode: 'BATCH-2026-Q4',
    supplierId: 'SUP-OEM-01',
    status: 'CLEARED',
    reason: 'Initial demo state — quarantine in Fleet Command to inspect blast radius',
    quarantinedAt: now,
  });

  const k1 = `${projectKey}-1`;
  const k2 = `${projectKey}-2`;
  const k3 = `${projectKey}-3`;
  const k4 = `${projectKey}-4`;

  const claims: PartClaim[] = [
    {
      issueKey: k1,
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-1001',
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q4',
      lotExpiryDate: '2027-06-30',
      installerAccountId: 'acct-demo-installer',
      approverAccountId: 'acct-demo-qa-lead',
      evaluatedAt: now,
    },
    {
      issueKey: k2,
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-1001',
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q3',
      lotExpiryDate: '2027-06-30',
      installerAccountId: 'acct-demo-installer',
      evaluatedAt: now,
    },
    {
      issueKey: k3,
      partNumber: 'ACT-900',
      serialNumber: 'SN-3009',
      supplierId: 'SUP-BAD-99',
      batchCode: 'BATCH-2026-X1',
      lotExpiryDate: '2025-11-30',
      installerAccountId: 'acct-demo-installer',
      evaluatedAt: now,
    },
    {
      issueKey: k4,
      partNumber: 'HYD-VALVE-44',
      serialNumber: 'SN-4002',
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q4',
      lotExpiryDate: '2027-08-15',
      installerAccountId: 'acct-demo-installer',
      approverAccountId: 'acct-demo-qa-lead',
      evaluatedAt: now,
    },
  ];

  await Promise.all(claims.map((c) => savePartClaim(c)));

  // Mint Receipt #1 and lock SN-1001 into the serial ledger for <P>-1
  const context = await getGateContext();
  const eval1 = evaluatePartGate(claims[0], context);
  let receiptChainHash = 'GENESIS';

  if (eval1.allowed && eval1.receipt) {
    const chained = await appendChainedReceipt(eval1.receipt);
    receiptChainHash = chained.chainHash;
    await recordSerialInLedger({
      serialNumber: 'SN-1001',
      partNumber: 'HYD-VALVE-44',
      issueKey: k1,
      supplierId: 'SUP-OEM-01',
      batchCode: 'BATCH-2026-Q4',
      receiptHash: chained.sha256,
      recordedAt: chained.payload.evaluatedAt,
    });
  }

  return {
    projectKey,
    suppliersSeeded: Object.keys(suppliers).length,
    repairsSeeded: [k1, k2, k3, k4],
    receiptMintedFor: k1,
    receiptChainHash,
    demoGuide: [
      `${k1}: Verified closed repair (Receipt minted, SN-1001 locked in ledger on BATCH-2026-Q4).`,
      `${k2}: Hard-blocked on DUPLICATE_SERIAL (SN-1001) + MISSING_SECOND_APPROVER.`,
      `${k3}: Hard-blocked on FLAGGED_SUPPLIER (SUP-BAD-99) + EXPIRED_PART_LOT (2025-11-30).`,
      `${k4}: Clean open repair on BATCH-2026-Q4 — quarantine BATCH-2026-Q4 to trigger 1 Critical Field Recall (${k1}) + 1 Open Blocked Repair (${k4}).`,
    ],
  };
}
