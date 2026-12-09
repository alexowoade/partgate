import api, { route } from '@forge/api';
import { evaluatePartGate, normalizeCode } from '../core/gate';
import { extractClaimFromText } from '../core/parser';
import { sha256Hex } from '../core/receipt';
import type { GateFailureCode, PartClaim } from '../core/types';
import {
  getGateContext,
  getLastAutoWarnHash,
  getPartClaim,
  saveLastAutoWarnHash,
  savePartClaim,
} from './storage';

const EARLY_WARN_CODES: Set<GateFailureCode> = new Set([
  'DUPLICATE_SERIAL',
  'FLAGGED_SUPPLIER',
  'QUARANTINED_BATCH',
  'EXPIRED_PART_LOT',
  'UNKNOWN_SUPPLIER',
]);

function flattenAdf(node: unknown): string {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(flattenAdf).join(' ');
  if (typeof node === 'object') {
    const obj = node as { text?: string; content?: unknown[] };
    const own = typeof obj.text === 'string' ? obj.text : '';
    const children = Array.isArray(obj.content) ? obj.content.map(flattenAdf).join(' ') : '';
    return `${own} ${children}`.trim();
  }
  return '';
}

interface IssueEvent {
  issue?: {
    key?: string;
    fields?: {
      summary?: string;
      description?: unknown;
      reporter?: { accountId?: string };
      assignee?: { accountId?: string };
    };
  };
}

export async function run(event: IssueEvent) {
  const issueKey = normalizeCode(event?.issue?.key ?? '');
  if (!issueKey) return;

  const summary = event?.issue?.fields?.summary ?? '';
  const description = flattenAdf(event?.issue?.fields?.description);
  const combinedText = `${summary}\n${description}`.trim();
  if (!combinedText) return;

  // Ignore PartGate's own recall remediation tickets
  if (summary.startsWith('[RECALL ACTION]')) return;

  const parsed = extractClaimFromText(combinedText);
  if (!parsed.hasActionableClaim) return;

  const existing = await getPartClaim(issueKey);
  const installerAccountId =
    existing?.installerAccountId ||
    event?.issue?.fields?.assignee?.accountId ||
    event?.issue?.fields?.reporter?.accountId ||
    'trigger-auto-staged';

  const mergedClaim: PartClaim = {
    issueKey,
    partNumber: existing?.partNumber || parsed.partNumber || 'UNSPECIFIED-PART',
    serialNumber: existing?.serialNumber || parsed.serialNumber || '',
    supplierId: existing?.supplierId || parsed.supplierId || '',
    batchCode: existing?.batchCode || parsed.batchCode || 'N/A',
    ...(existing?.lotExpiryDate || parsed.lotExpiryDate
      ? { lotExpiryDate: existing?.lotExpiryDate || parsed.lotExpiryDate }
      : {}),
    installerAccountId,
    approverAccountId: existing?.approverAccountId,
    evaluatedAt: new Date().toISOString(),
  };

  // Auto-stage only if we have a serial or supplier and didn't overwrite a fuller manual claim
  if (!existing && (mergedClaim.serialNumber || mergedClaim.supplierId)) {
    await savePartClaim(mergedClaim);
  }

  const gateContext = await getGateContext();
  const evaluation = evaluatePartGate(mergedClaim, gateContext);

  const criticalFailures = evaluation.failures.filter((f) => EARLY_WARN_CODES.has(f.code));
  if (criticalFailures.length === 0) return;

  const fingerprint = sha256Hex(
    JSON.stringify({
      issueKey,
      serialNumber: mergedClaim.serialNumber,
      supplierId: mergedClaim.supplierId,
      batchCode: mergedClaim.batchCode,
      codes: criticalFailures.map((f) => f.code).sort(),
    })
  );

  const lastHash = await getLastAutoWarnHash(issueKey);
  if (lastHash === fingerprint) {
    return; // Idempotent: already warned for this exact risk state
  }

  const bulletLines = criticalFailures.map((f) => `[${f.code}] ${f.message}`).join(' | ');

  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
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
                text: 'PartGate Proactive Early Warning (Zero-Click Trigger): ',
                marks: [{ type: 'strong' }],
              },
              {
                type: 'text',
                text: `Detected compliance risk before installation — ${bulletLines}. Open the PartGate Verification panel to resolve before closing.`,
              },
            ],
          },
        ],
      },
    }),
  });

  if (res.ok) {
    await saveLastAutoWarnHash(issueKey, fingerprint);
  }
}
