import { isValidIsoDate, normalizeBatchCode, normalizeCode } from './normalize';
import type { PartClaim } from './types';
import { CODE_RE } from './validation';

/*
 * AI-suggested part details, kept apart from PartClaim.
 *
 * A draft lives under its own storage key (partgate:draft:<issueKey>). It is never read by the gate,
 * never carries approval fields, and never changes the logged claim. Only a person confirming it in
 * the PartGate panel turns it into a claim, through the normal savePartClaim path.
 */

export type DraftSource = 'ROVO_CHAT_PHOTO' | 'ROVO_CHAT_TEXT';

export interface PartClaimDraft {
  issueKey: string;
  partNumber: string;
  serialNumber: string;
  supplierId?: string;
  batchCode?: string;
  lotExpiryDate?: string;
  source: DraftSource;
  /** What the agent read from, for example "Nameplate photo uploaded in Rovo chat". */
  sourceNote?: string;
  suggestedByAccountId: string;
  suggestedAt: string;
}

export interface DraftFields {
  partNumber: string;
  serialNumber: string;
  supplierId?: string;
  batchCode?: string;
  lotExpiryDate?: string;
}

export type DraftInputResult = { ok: true; value: DraftFields } | { ok: false; errors: string[] };

/**
 * Validates agent-supplied draft fields. Part number and serial are required, because those are what a
 * photo of a label shows. Supplier, batch, and expiry are optional but must be well-formed if present.
 */
export function validateDraftInput(raw: {
  partNumber?: unknown;
  serialNumber?: unknown;
  supplierId?: unknown;
  batchCode?: unknown;
  lotExpiryDate?: unknown;
}): DraftInputResult {
  const errors: string[] = [];
  const code = (label: string, value: unknown, required: boolean): string | undefined => {
    const text = normalizeCode(String(value ?? ''));
    if (!text) {
      if (required) errors.push(`${label} is required.`);
      return undefined;
    }
    if (!CODE_RE.test(text)) {
      errors.push(`${label} "${text.slice(0, 40)}" may only contain letters, digits, and . _ - / # (max 64 characters).`);
      return undefined;
    }
    return text;
  };

  const partNumber = code('Part number', raw.partNumber, true);
  const serialNumber = code('Serial number', raw.serialNumber, true);
  const supplierId = code('Supplier ID', raw.supplierId, false);
  const batch = code('Batch code', raw.batchCode, false);
  const expiryText = String(raw.lotExpiryDate ?? '').trim();
  if (expiryText && !isValidIsoDate(expiryText)) {
    errors.push(`Lot expiry date "${expiryText.slice(0, 20)}" must be a real date in YYYY-MM-DD format.`);
  }

  if (errors.length > 0 || !partNumber || !serialNumber) return { ok: false, errors };
  return {
    ok: true,
    value: {
      partNumber,
      serialNumber,
      ...(supplierId ? { supplierId } : {}),
      ...(batch && batch !== 'N/A' ? { batchCode: batch } : {}),
      ...(expiryText ? { lotExpiryDate: expiryText } : {}),
    },
  };
}

/**
 * True when every field the draft provides equals the logged claim. Fields the draft leaves out (for
 * example a supplier not visible in the photo) are not compared.
 */
export function draftMatchesClaim(draft: DraftFields, claim: PartClaim): boolean {
  if (normalizeCode(draft.partNumber) !== normalizeCode(claim.partNumber)) return false;
  if (normalizeCode(draft.serialNumber) !== normalizeCode(claim.serialNumber)) return false;
  if (draft.supplierId && normalizeCode(draft.supplierId) !== normalizeCode(claim.supplierId)) return false;
  if (draft.batchCode && normalizeBatchCode(draft.batchCode) !== normalizeBatchCode(claim.batchCode)) return false;
  if (draft.lotExpiryDate && draft.lotExpiryDate !== (claim.lotExpiryDate ?? '')) return false;
  return true;
}
