import { isValidIsoDate, normalizeBatchCode, normalizeCode } from './normalize';

/** Jira issue key, e.g. REP-12. */
export const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,49}-[1-9]\d{0,9}$/;
/** Part numbers, serials, supplier IDs and batch codes as printed on labels. */
export const CODE_RE = /^[A-Z0-9][A-Z0-9._\-\/#]{0,63}$/;

export const MAX_ESCALATION_SUMMARY = 2000;
export const MAX_REASON_LENGTH = 300;

export function normalizeIssueKey(raw: unknown): string | null {
  const key = normalizeCode(String(raw ?? ''));
  return ISSUE_KEY_RE.test(key) ? key : null;
}

export function normalizeProjectKey(raw: unknown): string | null {
  const key = normalizeCode(String(raw ?? ''));
  return /^[A-Z][A-Z0-9_]{0,49}$/.test(key) ? key : null;
}

export function normalizeIdentifier(raw: unknown): string | null {
  const value = normalizeCode(String(raw ?? ''));
  return CODE_RE.test(value) ? value : null;
}

export function clampText(raw: unknown, max: number): string {
  return String(raw ?? '').trim().slice(0, max);
}

export interface ClaimInput {
  partNumber: string;
  serialNumber: string;
  supplierId: string;
  batchCode: string;
  lotExpiryDate?: string;
}

export type ClaimInputResult =
  | { ok: true; value: ClaimInput }
  | { ok: false; errors: string[] };

/** Validates technician- or agent-supplied claim fields before they reach storage. */
export function validateClaimInput(raw: {
  partNumber?: unknown;
  serialNumber?: unknown;
  supplierId?: unknown;
  batchCode?: unknown;
  lotExpiryDate?: unknown;
}): ClaimInputResult {
  const errors: string[] = [];

  const required = (label: string, value: unknown): string => {
    const text = normalizeCode(String(value ?? ''));
    if (!text) {
      errors.push(`${label} is required.`);
      return '';
    }
    if (!CODE_RE.test(text)) {
      errors.push(
        `${label} "${text.slice(0, 40)}" may only contain letters, digits, and . _ - / # (max 64 characters).`
      );
      return '';
    }
    return text;
  };

  const partNumber = required('Part number', raw.partNumber);
  const serialNumber = required('Serial number', raw.serialNumber);
  const supplierId = required('Supplier ID', raw.supplierId);

  let batchCode = normalizeBatchCode(String(raw.batchCode ?? ''));
  if (batchCode !== 'N/A' && !CODE_RE.test(batchCode)) {
    errors.push(`Batch code "${batchCode.slice(0, 40)}" has invalid characters.`);
    batchCode = 'N/A';
  }

  const expiryText = String(raw.lotExpiryDate ?? '').trim();
  let lotExpiryDate: string | undefined;
  if (expiryText) {
    if (!isValidIsoDate(expiryText)) {
      errors.push(`Lot expiry date "${expiryText.slice(0, 20)}" must be a real date in YYYY-MM-DD format.`);
    } else {
      lotExpiryDate = expiryText;
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      partNumber,
      serialNumber,
      supplierId,
      batchCode,
      ...(lotExpiryDate ? { lotExpiryDate } : {}),
    },
  };
}
