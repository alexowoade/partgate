import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { generateReceipt } from '../core/receipt';
import type { PartClaim, SupplierRecord } from '../core/types';
import {
  getSerialLedger,
  getSuppliers,
  recordSerialInLedger,
  savePartClaim,
  saveStoredReceipt,
  saveSuppliers,
} from './storage';

const resolver = new Resolver();

const DEMO_SUPPLIERS: Record<string, SupplierRecord> = {
  'SUP-OEM-01': {
    supplierId: 'SUP-OEM-01',
    name: 'Apex OEM Hydraulics',
    status: 'APPROVED',
  },
  'SUP-BAD-99': {
    supplierId: 'SUP-BAD-99',
    name: 'GreyMarket Parts Co',
    status: 'FLAGGED',
    reason: 'Counterfeit batch reported on 2026-11-18',
  },
  'SUP-SUS-07': {
    supplierId: 'SUP-SUS-07',
    name: 'Unverified Surplus Supply',
    status: 'SUSPENDED',
    reason: 'Failed ISO-9001 lot traceability audit',
  },
};

interface ProjectIssueType {
  id: string;
  name: string;
  subtask?: boolean;
}

async function resolveIssueType(projectKey: string): Promise<{ id: string; name: string }> {
  const res = await api.asUser().requestJira(route`/rest/api/3/project/${projectKey}`, {
    headers: { Accept: 'application/json' },
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Project lookup for "${projectKey}" failed (${res.status}): ${errText}`);
  }

  const project = (await res.json()) as { issueTypes?: ProjectIssueType[] };
  const nonSubtasks = (project.issueTypes ?? []).filter((t) => !t.subtask);
  const chosen =
    nonSubtasks.find((t) => t.name.toLowerCase() === 'task') ?? nonSubtasks[0];

  if (!chosen) {
    throw new Error(`No standard issue types found in project "${projectKey}".`);
  }

  return { id: chosen.id, name: chosen.name };
}

async function createJiraIssue(
  projectKey: string,
  issueTypeId: string,
  summary: string,
  description: string
): Promise<string> {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: {
        project: { key: projectKey },
        summary,
        issuetype: { id: issueTypeId },
        description: {
          type: 'doc',
          version: 1,
          content: [
            {
              type: 'paragraph',
              content: [{ type: 'text', text: description }],
            },
          ],
        },
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`POST /rest/api/3/issue failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { key: string };
  return data.key;
}

resolver.define('getAdminSummary', async () => {
  const [suppliers, ledger] = await Promise.all([
    getSuppliers(),
    getSerialLedger(),
  ]);
  return {
    supplierCount: Object.keys(suppliers).length,
    ledgerCount: Object.keys(ledger).length,
    suppliers: Object.values(suppliers),
  };
});

resolver.define('seedDemo', async ({ payload, context }) => {
  const projectKey = String(payload?.projectKey ?? '').trim().toUpperCase();
  const now = new Date().toISOString();
  const callerId = String(context.accountId ?? 'demo-installer-1');
  const logs: string[] = [];
  const errors: string[] = [];

  logs.push(`Received projectKey="${projectKey || '(empty)'}", caller=${callerId}`);

  // 1. Seed supplier directory
  await saveSuppliers(DEMO_SUPPLIERS);
  logs.push(`Saved ${Object.keys(DEMO_SUPPLIERS).length} suppliers to KVS.`);

  // 2. Seed baseline verified receipt in ledger to arm duplicate-serial detection
  const baselineReceipt = generateReceipt({
    version: '1.0',
    issueKey: 'REP-14',
    partNumber: 'HYD-VALVE-44',
    serialNumber: 'SN-USED-001',
    supplierId: 'SUP-OEM-01',
    batchCode: 'B-2026-Q3',
    installerAccountId: 'demo-tech-baseline',
    approverAccountId: 'demo-lead-baseline',
    evaluatedAt: '2026-12-01T10:00:00.000Z',
  });

  await Promise.all([
    saveStoredReceipt('REP-14', baselineReceipt),
    recordSerialInLedger({
      serialNumber: 'SN-USED-001',
      partNumber: 'HYD-VALVE-44',
      issueKey: 'REP-14',
      receiptHash: baselineReceipt.sha256,
      recordedAt: baselineReceipt.payload.evaluatedAt,
    }),
  ]);
  logs.push('Locked baseline serial SN-USED-001 onto REP-14.');

  const createdIssues: Array<{ key: string; scenario: string }> = [];

  if (!projectKey) {
    const msg = 'No projectKey received — skipped creating demo tickets. Enter a Jira Project Key (e.g., REP) and run again.';
    errors.push(msg);
    console.warn(`[PartGate Seeder] ${msg}`);
    return {
      seeded: false,
      projectKey,
      supplierCount: Object.keys(DEMO_SUPPLIERS).length,
      baselineSerial: 'SN-USED-001 (locked to REP-14)',
      createdIssues,
      logs,
      errors,
    };
  }

  let issueType: { id: string; name: string };
  try {
    issueType = await resolveIssueType(projectKey);
    logs.push(`Resolved project ${projectKey} issue type: "${issueType.name}" (id=${issueType.id}).`);
  } catch (err: any) {
    const msg = err?.message || String(err);
    errors.push(msg);
    console.error(`[PartGate Seeder] ${msg}`);
    return {
      seeded: false,
      projectKey,
      supplierCount: Object.keys(DEMO_SUPPLIERS).length,
      baselineSerial: 'SN-USED-001 (locked to REP-14)',
      createdIssues,
      logs,
      errors,
    };
  }

  const suffix = Date.now().toString().slice(-4);
  const scenarios: Array<{
    scenario: string;
    summary: string;
    description: string;
    claim: Omit<PartClaim, 'issueKey'>;
  }> = [
    {
      scenario: 'Clean Pass (Ready to Close)',
      summary: '[PartGate Demo] Replace Hydraulic Valve - Clean OEM Part',
      description:
        'OEM part installed and signed off by a second approver. Should pass the validator and mint a SHA-256 receipt.',
      claim: {
        partNumber: 'HYD-VALVE-44',
        serialNumber: `SN-CLEAN-${suffix}`,
        supplierId: 'SUP-OEM-01',
        batchCode: 'B-2026-Q4',
        installerAccountId: 'demo-tech-01',
        approverAccountId: 'demo-lead-02',
        evaluatedAt: now,
      },
    },
    {
      scenario: 'Duplicate Serial Trap (Hard Blocked)',
      summary: '[PartGate Demo] Pump Seal Repair - Reused Serial SN-USED-001',
      description:
        'Attempting to close this ticket triggers DUPLICATE_SERIAL because SN-USED-001 is already locked to REP-14.',
      claim: {
        partNumber: 'HYD-VALVE-44',
        serialNumber: 'SN-USED-001',
        supplierId: 'SUP-OEM-01',
        batchCode: 'B-2026-Q4',
        installerAccountId: 'demo-tech-01',
        approverAccountId: 'demo-lead-02',
        evaluatedAt: now,
      },
    },
    {
      scenario: 'Flagged Supplier Trap (Hard Blocked)',
      summary: '[PartGate Demo] Actuator Swap - Flagged Supplier SUP-BAD-99',
      description:
        'Attempting to close triggers FLAGGED_SUPPLIER for GreyMarket Parts Co.',
      claim: {
        partNumber: 'ACT-900',
        serialNumber: `SN-FLAG-${suffix}`,
        supplierId: 'SUP-BAD-99',
        batchCode: 'B-UNKNOWN',
        installerAccountId: 'demo-tech-01',
        approverAccountId: 'demo-lead-02',
        evaluatedAt: now,
      },
    },
    {
      scenario: 'Awaiting 2nd-Person Sign-Off (Hard Blocked)',
      summary: '[PartGate Demo] Sensor Replacement - Missing 2nd Approver',
      description:
        'Part and supplier are valid, but second-person sign-off is missing. Click Sign Off as another user to unblock.',
      claim: {
        partNumber: 'SNS-TEMP-12',
        serialNumber: `SN-SIGN-${suffix}`,
        supplierId: 'SUP-OEM-01',
        batchCode: 'B-2026-Q4',
        installerAccountId: callerId,
        approverAccountId: undefined,
        evaluatedAt: now,
      },
    },
  ];

  for (const s of scenarios) {
    try {
      const key = await createJiraIssue(projectKey, issueType.id, s.summary, s.description);
      await savePartClaim({ issueKey: key, ...s.claim });
      createdIssues.push({ key, scenario: s.scenario });
      logs.push(`Created ${key} (${s.scenario}).`);
    } catch (err: any) {
      const msg = `${s.scenario}: ${err?.message || String(err)}`;
      errors.push(msg);
      console.error(`[PartGate Seeder] ${msg}`);
    }
  }

  console.log(`[PartGate Seeder] Done: ${createdIssues.length} created, ${errors.length} errors.`);

  return {
    seeded: errors.length === 0 && createdIssues.length === scenarios.length,
    projectKey,
    supplierCount: Object.keys(DEMO_SUPPLIERS).length,
    baselineSerial: 'SN-USED-001 (locked to REP-14)',
    createdIssues,
    logs,
    errors,
  };
});

export const handler = resolver.getDefinitions();
