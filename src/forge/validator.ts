import { evaluatePartGate, normalizeCode } from '../core/gate';
import {
  appendChainedReceipt,
  getGateContext,
  getPartClaim,
  recordSerialInLedger,
} from './storage';

interface ValidatorEvent {
  issue?: {
    key?: string;
  };
}

export async function run(event: ValidatorEvent) {
  const issueKey = event?.issue?.key;
  if (!issueKey) {
    return {
      result: false,
      errorMessage: 'PartGate: Unable to resolve Jira issue key for validation.',
    };
  }

  const claim = await getPartClaim(issueKey);
  if (!claim) {
    return {
      result: false,
      errorMessage:
        'PartGate BLOCKED: No replacement part claim logged. Open the PartGate Verification panel to log part details and obtain second-person sign-off.',
    };
  }

  const context = await getGateContext();
  const evaluation = evaluatePartGate(
    { ...claim, evaluatedAt: new Date().toISOString() },
    context
  );

  if (!evaluation.allowed || !evaluation.receipt) {
    const summary = evaluation.failures
      .map((f) => `[${f.code}] ${f.message}`)
      .join(' | ');
    return {
      result: false,
      errorMessage: `PartGate BLOCKED: ${summary}`,
    };
  }

  // Append to tamper-evident hash chain and lock serial + provenance in the ledger
  const chained = await appendChainedReceipt(evaluation.receipt);
  await recordSerialInLedger({
    serialNumber: normalizeCode(claim.serialNumber),
    partNumber: normalizeCode(claim.partNumber),
    issueKey: normalizeCode(issueKey),
    supplierId: normalizeCode(claim.supplierId),
    batchCode: normalizeCode(claim.batchCode ?? 'N/A'),
    receiptHash: chained.sha256,
    recordedAt: chained.payload.evaluatedAt,
  });

  return { result: true };
}
