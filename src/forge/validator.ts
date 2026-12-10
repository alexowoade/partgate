import { evaluatePartGate, normalizeCode } from '../core/gate';
import { sameReceiptContent } from '../core/receipt';
import type { ChainedReceipt, VerificationReceipt } from '../core/types';
import {
  appendChainedReceipt,
  getGateContext,
  getPartClaim,
  getRecallTicket,
  getStoredReceipt,
  lockSerialInLedger,
} from './storage';
import { stampVerificationCertificate } from './witness';
import { publishReceipt } from './graphConnector';

interface ValidatorEvent {
  issue?: {
    key?: string;
  };
}

interface ValidatorResult {
  result: boolean;
  errorMessage?: string;
}

function blocked(message: string): ValidatorResult {
  return { result: false, errorMessage: `PartGate BLOCKED: ${message}` };
}

function isChained(receipt: ChainedReceipt | VerificationReceipt | null): receipt is ChainedReceipt {
  return Boolean(receipt && 'chainHash' in receipt && receipt.chainHash);
}

/**
 * Jira workflow validator. Fails closed: any missing data, rule failure, or unexpected
 * error blocks the transition. Side effects run in an order that is safe to retry:
 *   1. lock the serial (atomic; a concurrent close of the same part loses here)
 *   2. append the receipt to the hash chain, or reuse the existing receipt on a retry
 *   3. post the witness certificate comment (best effort, idempotent)
 */
export async function run(event: ValidatorEvent): Promise<ValidatorResult> {
  const issueKey = normalizeCode(event?.issue?.key ?? '');
  if (!issueKey) {
    return blocked('Unable to resolve the Jira issue key for validation.');
  }

  try {
    const claim = await getPartClaim(issueKey);
    if (!claim) {
      if (await getRecallTicket(issueKey)) {
        return { result: true };
      }
      return blocked(
        '[NO_CLAIM_LOGGED] No replacement part claim is logged. Open the PartGate Verification panel to log part details and obtain second-person sign-off.'
      );
    }

    const evaluatedAt = new Date().toISOString();
    const [context, storedReceipt] = await Promise.all([
      getGateContext(),
      getStoredReceipt(issueKey),
    ]);
    const evaluation = evaluatePartGate({ ...claim, evaluatedAt }, context);

    if (!evaluation.allowed || !evaluation.receipt) {
      return blocked(evaluation.failures.map((f) => `[${f.code}] ${f.message}`).join(' | '));
    }

    // Re-closing an issue with an unchanged, already-receipted claim reuses that receipt.
    const reuse =
      isChained(storedReceipt) && sameReceiptContent(storedReceipt.payload, evaluation.receipt.payload)
        ? storedReceipt
        : null;
    const receiptHash = reuse ? reuse.sha256 : evaluation.receipt.sha256;
    const payload = evaluation.receipt.payload;

    const lock = await lockSerialInLedger({
      serialNumber: payload.serialNumber,
      partNumber: payload.partNumber,
      issueKey,
      supplierId: payload.supplierId,
      batchCode: payload.batchCode,
      receiptHash,
      recordedAt: reuse ? reuse.payload.evaluatedAt : evaluatedAt,
    });
    if (!lock.locked) {
      return blocked(
        `[DUPLICATE_SERIAL] Serial ${payload.serialNumber} was locked to ${lock.existing.issueKey} by a concurrent close.`
      );
    }

    const chained = reuse ?? (await appendChainedReceipt(evaluation.receipt));
    await stampVerificationCertificate(issueKey, chained);
    if (!reuse) {
      // Best effort and non-throwing: the close never depends on Teamwork Graph.
      await publishReceipt(chained);
    }

    return { result: true };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(`[PartGate validator] ${issueKey}: ${detail}`);
    return blocked(
      `Verification could not complete (${detail.slice(0, 160)}). The close was blocked to stay safe. Retry in a moment.`
    );
  }
}
