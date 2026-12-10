import { applyApproval } from '../core/approval';
import { evaluatePartGate, normalizeCode } from '../core/gate';
import type { PartClaim, SupplierRecord } from '../core/types';
import { createIssue, doc, paragraph, resolveIssueType, strong } from './jira';
import {
  appendChainedReceipt,
  getGateContext,
  lockSerialInLedger,
  savePartClaim,
  setBatchQuarantine,
  upsertSuppliers,
} from './storage';
import { stampVerificationCertificate } from './witness';
import { syncAll } from './graphConnector';

/**
 * One guided demo scenario, shared by the admin page and Fleet Command.
 *
 * It creates real Jira issues (as the calling user) so every key it reports exists, and it is
 * safe to run again: each run uses fresh serial numbers and only upserts reference data.
 *
 * Synthetic accounts (demo-*) stand in for a technician and a QA lead so a single judge can play
 * the second person: scenario 4 is installed by "demo-technician-01", so the judge can sign it off.
 */

export const DEMO_TECHNICIAN = 'demo-technician-01';
export const DEMO_QA_LEAD = 'demo-qa-lead-02';
export const DEMO_RECALL_BATCH = 'BATCH-2026-Q4';
export const DEMO_FLAGGED_SUPPLIER = 'SUP-BAD-99';

const DEMO_SUPPLIERS: SupplierRecord[] = [
  { supplierId: 'SUP-OEM-01', name: 'AeroOEM Hydraulics', status: 'APPROVED' },
  { supplierId: 'SUP-MED-02', name: 'PrecisionMed Systems', status: 'APPROVED' },
  {
    supplierId: DEMO_FLAGGED_SUPPLIER,
    name: 'GreyMarket Parts Co',
    status: 'FLAGGED',
    reason: 'Counterfeit hydraulic seal lot reported in an airworthiness safety bulletin',
  },
  {
    supplierId: 'SUP-SUS-07',
    name: 'Unverified Surplus Supply',
    status: 'SUSPENDED',
    reason: 'Failed ISO 9001 lot traceability audit',
  },
];

export interface SeededIssue {
  key: string;
  scenario: string;
  expected: string;
}

export interface SeedDemoSummary {
  seeded: boolean;
  projectKey: string;
  suppliersSeeded: number;
  createdIssues: SeededIssue[];
  receiptMintedFor: string | null;
  receiptChainHash: string | null;
  demoGuide: string[];
  logs: string[];
  errors: string[];
}

interface Scenario {
  scenario: string;
  expected: string;
  summary: string;
  notes: string;
  claim: Omit<PartClaim, 'issueKey' | 'evaluatedAt'>;
  preVerified?: boolean;
}

export async function seedDemo(options: {
  projectKey: string;
  callerAccountId: string;
}): Promise<SeedDemoSummary> {
  const projectKey = normalizeCode(options.projectKey);
  const caller = options.callerAccountId;
  const now = new Date().toISOString();
  const logs: string[] = [];
  const errors: string[] = [];
  const createdIssues: SeededIssue[] = [];
  let receiptMintedFor: string | null = null;
  let receiptChainHash: string | null = null;

  await upsertSuppliers(DEMO_SUPPLIERS);
  logs.push(`Registered ${DEMO_SUPPLIERS.length} suppliers (2 approved, 1 flagged, 1 suspended).`);

  await setBatchQuarantine({
    batchCode: DEMO_RECALL_BATCH,
    supplierId: 'SUP-OEM-01',
    status: 'CLEARED',
    reason: 'Demo start state. Quarantine it in Fleet Command to see the recall blast radius.',
    quarantinedAt: now,
  });
  logs.push(`Set ${DEMO_RECALL_BATCH} to CLEARED.`);

  let issueTypeId: string;
  try {
    const issueType = await resolveIssueType('user', projectKey);
    issueTypeId = issueType.id;
    logs.push(`Using issue type "${issueType.name}" in ${projectKey}.`);
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err));
    return {
      seeded: false,
      projectKey,
      suppliersSeeded: DEMO_SUPPLIERS.length,
      createdIssues,
      receiptMintedFor,
      receiptChainHash,
      demoGuide: [],
      logs,
      errors,
    };
  }

  const run = Date.now().toString(36).toUpperCase().slice(-5);
  const sn = (n: string) => `SN-${run}-${n}`;

  const scenarios: Scenario[] = [
    {
      scenario: 'Verified repair (receipt minted)',
      expected: 'PASS. Receipt #N minted, serial locked, witness certificate posted as a comment.',
      summary: '[PartGate Demo] Hydraulic valve replaced and verified',
      notes: `Replaced hydraulic valve. P/N: HYD-VALVE-44, S/N: ${sn('1001')}, Supplier: SUP-OEM-01, Batch: ${DEMO_RECALL_BATCH}, Exp: 2027-06-30. Inspected by QA lead.`,
      claim: {
        partNumber: 'HYD-VALVE-44',
        serialNumber: sn('1001'),
        supplierId: 'SUP-OEM-01',
        batchCode: DEMO_RECALL_BATCH,
        lotExpiryDate: '2027-06-30',
        installerAccountId: DEMO_TECHNICIAN,
      },
      preVerified: true,
    },
    {
      scenario: 'Reused serial (counterfeit trap)',
      expected: 'BLOCKED: DUPLICATE_SERIAL + MISSING_SECOND_APPROVER.',
      summary: '[PartGate Demo] Pump seal repair with a reused serial',
      notes: `Fitted replacement valve. P/N: HYD-VALVE-44, S/N: ${sn('1001')}, Supplier: SUP-OEM-01, Batch: BATCH-2026-Q3, Exp: 2027-06-30.`,
      claim: {
        partNumber: 'HYD-VALVE-44',
        serialNumber: sn('1001'),
        supplierId: 'SUP-OEM-01',
        batchCode: 'BATCH-2026-Q3',
        lotExpiryDate: '2027-06-30',
        installerAccountId: DEMO_TECHNICIAN,
      },
    },
    {
      scenario: 'Grey-market supplier, expired lot',
      expected: 'BLOCKED: FLAGGED_SUPPLIER + EXPIRED_PART_LOT + MISSING_SECOND_APPROVER.',
      summary: '[PartGate Demo] Actuator swap from a flagged supplier',
      notes: `Actuator swapped. P/N: ACT-900, S/N: ${sn('3009')}, Supplier: ${DEMO_FLAGGED_SUPPLIER}, Batch: BATCH-2026-X1, Exp: 2025-11-30.`,
      claim: {
        partNumber: 'ACT-900',
        serialNumber: sn('3009'),
        supplierId: DEMO_FLAGGED_SUPPLIER,
        batchCode: 'BATCH-2026-X1',
        lotExpiryDate: '2025-11-30',
        installerAccountId: DEMO_TECHNICIAN,
      },
    },
    {
      scenario: 'Clean part awaiting YOUR sign-off',
      expected:
        'BLOCKED: MISSING_SECOND_APPROVER. Sign off in the panel (you are the second person), then close it to mint a receipt.',
      summary: '[PartGate Demo] Hydraulic valve awaiting QA sign-off',
      notes: `Installed new valve. P/N: HYD-VALVE-44, S/N: ${sn('4002')}, Supplier: SUP-OEM-01, Batch: ${DEMO_RECALL_BATCH}, Exp: 2027-08-15.`,
      claim: {
        partNumber: 'HYD-VALVE-44',
        serialNumber: sn('4002'),
        supplierId: 'SUP-OEM-01',
        batchCode: DEMO_RECALL_BATCH,
        lotExpiryDate: '2027-08-15',
        installerAccountId: DEMO_TECHNICIAN,
      },
    },
    {
      scenario: 'Four-eyes trap (you are the installer)',
      expected: 'BLOCKED: MISSING_SECOND_APPROVER. Try to sign off yourself: PartGate refuses (SELF_APPROVAL_FORBIDDEN).',
      summary: '[PartGate Demo] Temperature sensor you installed yourself',
      notes: `Replaced sensor. P/N: SNS-TEMP-12, S/N: ${sn('5005')}, Supplier: SUP-MED-02, Batch: BATCH-2026-M2, Exp: 2027-12-31.`,
      claim: {
        partNumber: 'SNS-TEMP-12',
        serialNumber: sn('5005'),
        supplierId: 'SUP-MED-02',
        batchCode: 'BATCH-2026-M2',
        lotExpiryDate: '2027-12-31',
        installerAccountId: caller,
      },
    },
  ];

  for (const s of scenarios) {
    try {
      const key = await createIssue(
        'user',
        projectKey,
        issueTypeId,
        s.summary,
        doc(
          paragraph(strong('Technician notes: '), s.notes),
          paragraph(strong('PartGate demo expectation: '), s.expected)
        )
      );

      let claim: PartClaim = { issueKey: key, ...s.claim, evaluatedAt: now };
      if (s.preVerified) {
        claim = applyApproval(claim, DEMO_QA_LEAD, 'DEMO:SEEDED', now);
      }
      await savePartClaim(claim, { allowApproval: s.preVerified === true });

      if (s.preVerified) {
        const evaluation = evaluatePartGate(claim, await getGateContext());
        if (evaluation.allowed && evaluation.receipt) {
          const p = evaluation.receipt.payload;
          await lockSerialInLedger({
            serialNumber: p.serialNumber,
            partNumber: p.partNumber,
            issueKey: key,
            supplierId: p.supplierId,
            batchCode: p.batchCode,
            receiptHash: evaluation.receipt.sha256,
            recordedAt: now,
          });
          const chained = await appendChainedReceipt(evaluation.receipt);
          await stampVerificationCertificate(key, chained);
          receiptMintedFor = key;
          receiptChainHash = chained.chainHash;
          logs.push(`${key}: minted receipt #${chained.sequenceNumber}, locked ${p.serialNumber}.`);
        } else {
          errors.push(
            `${key}: expected a clean pass but got ${evaluation.failures.map((f) => f.code).join(', ')}.`
          );
        }
      }

      createdIssues.push({ key, scenario: s.scenario, expected: s.expected });
      logs.push(`Created ${key}: ${s.scenario}.`);
    } catch (err) {
      errors.push(`${s.scenario}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const k = (i: number) => createdIssues[i]?.key ?? '(not created)';

  // Mirror the new receipt and the flagged-supplier advisory into Teamwork Graph if the connector is on.
  const graphSync = await syncAll();
  if (graphSync.published > 0) logs.push(`Published ${graphSync.published} document(s) to Teamwork Graph.`);
  if (graphSync.errors.length > 0) logs.push(`Teamwork Graph sync notes: ${graphSync.errors.join(' | ')}`);
  const demoGuide = [
    `1. Open ${k(1)} and ${k(2)}: the PartGate panel shows the exact blockers. Try to close them and the workflow validator refuses.`,
    `2. Open ${k(4)} and click Sign Off: PartGate refuses because you are the installer (four-eyes rule).`,
    `3. Open ${k(3)}, click Sign Off as the second person, then close it. A receipt is minted and a witness certificate comment appears.`,
    `4. Edit any field on ${k(3)} after signing off: the approval is cleared automatically (STALE_APPROVAL protection).`,
    `5. In Fleet Command, quarantine ${DEMO_RECALL_BATCH}: ${k(0)} becomes a critical field recall and open repairs on that batch are hard-blocked.`,
    '6. Run the tamper drill and export the audit pack, then verify it offline with node scripts/verify-pack.mjs audit-pack.json --public-key shop.pem (copy shop.pem, the site Ed25519 public key, from PartGate Admin & Demo).',
  ];

  return {
    seeded: errors.length === 0 && createdIssues.length === scenarios.length,
    projectKey,
    suppliersSeeded: DEMO_SUPPLIERS.length,
    createdIssues,
    receiptMintedFor,
    receiptChainHash,
    demoGuide,
    logs,
    errors,
  };
}
