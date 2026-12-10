import { evaluatePartGate, normalizeBatchCode, normalizeCode } from '../core/gate';
import { extractClaimFromText } from '../core/parser';
import { sha256Hex } from '../core/receipt';
import type { GateFailureCode, PartClaim } from '../core/types';
import { projectKeyOf } from './authz';
import { addComment, doc, paragraph, strong } from './jira';
import {
  getGateContext,
  getLastAutoWarnHash,
  getPartClaim,
  getRecallTicket,
  getSettings,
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

  const settings = await getSettings();
  const monitored = (settings.monitoredProjectKeys ?? []).map(normalizeCode);
  if (monitored.length > 0 && !monitored.includes(projectKeyOf(issueKey))) return;

  const summary = event?.issue?.fields?.summary ?? '';
  const description = flattenAdf(event?.issue?.fields?.description);
  const combinedText = `${summary}\n${description}`.trim();
  if (!combinedText) return;

  // Ignore PartGate's own recall remediation tickets
  if (summary.startsWith('[RECALL ACTION]') || (await getRecallTicket(issueKey))) return;

  const parsed = extractClaimFromText(combinedText);
  if (!parsed.hasActionableClaim) return;

  const existing = await getPartClaim(issueKey);
  const installerAccountId =
    existing?.installerAccountId ||
    event?.issue?.fields?.assignee?.accountId ||
    event?.issue?.fields?.reporter?.accountId ||
    '';

  const mergedClaim: PartClaim = existing ?? {
    issueKey,
    partNumber: parsed.partNumber ?? '',
    serialNumber: parsed.serialNumber ?? '',
    supplierId: parsed.supplierId ?? '',
    batchCode: normalizeBatchCode(parsed.batchCode),
    ...(parsed.lotExpiryDate ? { lotExpiryDate: parsed.lotExpiryDate } : {}),
    installerAccountId,
    evaluatedAt: new Date().toISOString(),
  };

  // Auto-stage a draft only for a new claim with an identified installer. Missing fields stay
  // empty so the gate reports INVALID_CLAIM_FIELDS until a technician completes them.
  if (!existing && installerAccountId && (mergedClaim.serialNumber || mergedClaim.supplierId)) {
    await savePartClaim(mergedClaim);
  }

  const gateContext = await getGateContext();
  const evaluation = evaluatePartGate(
    { ...mergedClaim, evaluatedAt: new Date().toISOString() },
    gateContext
  );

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

  const res = await addComment(
    'app',
    issueKey,
    doc(
      paragraph(
        strong('PartGate early warning: '),
        `Compliance risk detected before installation: ${bulletLines}. Open the PartGate Verification panel to resolve it before closing.`
      )
    )
  );

  if (res.ok) {
    await saveLastAutoWarnHash(issueKey, fingerprint);
  }
}
