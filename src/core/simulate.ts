import { evaluatePartGate, type GateContext } from './gate';
import type { GateFailure, GateFailureCode } from './types';
import type { ClaimInput } from './validation';

/** Codes about the person signing, which a pre-purchase check cannot satisfy and does not judge. */
const SIGN_OFF_CODES: ReadonlySet<GateFailureCode> = new Set([
  'MISSING_SECOND_APPROVER',
  'SELF_APPROVAL_FORBIDDEN',
  'STALE_APPROVAL',
]);

const SIMULATION_ISSUE_KEY = 'PARTGATE-SIMULATION';

export interface PartSimulationResult {
  verdict: 'PART_ACCEPTABLE' | 'PART_REJECTED';
  failures: GateFailure[];
  evaluatedFor: string;
  note: string;
}

/**
 * Runs the part rules (serial reuse, supplier, batch quarantine, lot expiry) on a hypothetical
 * part without saving anything. Sign-off rules are skipped: the result says whether the part
 * itself would pass, not whether a repair could close.
 */
export function simulatePartCheck(
  part: ClaimInput,
  context: GateContext,
  options: { evaluationDate: string; issueKey?: string; installerAccountId: string }
): PartSimulationResult {
  const result = evaluatePartGate(
    {
      issueKey: options.issueKey ?? SIMULATION_ISSUE_KEY,
      ...part,
      installerAccountId: options.installerAccountId,
      evaluatedAt: `${options.evaluationDate}T12:00:00.000Z`,
    },
    context
  );
  const failures = result.failures.filter((f) => !SIGN_OFF_CODES.has(f.code));
  return {
    verdict: failures.length === 0 ? 'PART_ACCEPTABLE' : 'PART_REJECTED',
    failures,
    evaluatedFor: options.evaluationDate,
    note:
      failures.length === 0
        ? 'This part would pass the part checks on that date. Closing the repair still needs an independent second-person sign-off.'
        : 'This part would be blocked. Do not buy or install it until each failure is resolved.',
  };
}
