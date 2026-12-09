export interface ParsedClaimDraft {
  partNumber?: string;
  serialNumber?: string;
  supplierId?: string;
  batchCode?: string;
  lotExpiryDate?: string;
  matchedFields: string[];
  hasActionableClaim: boolean;
}

function cleanToken(value?: string): string | undefined {
  if (!value) return undefined;
  const normalized = value.trim().replace(/[.,;:\)\]]+$/, '').toUpperCase();
  return normalized.length >= 3 ? normalized : undefined;
}

function matchFirst(text: string, patterns: RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) {
      const cleaned = cleanToken(match[1]);
      if (cleaned) return cleaned;
    }
  }
  return undefined;
}

/**
 * Pure deterministic extractor for Jira ticket summaries, descriptions, and technician notes.
 * Runs with zero LLM latency and zero hallucination risk.
 */
export function extractClaimFromText(rawText: string): ParsedClaimDraft {
  const text = rawText ?? '';

  const serialNumber = matchFirst(text, [
    /\b(?:serial\s*(?:no|num|number|id|#)|s\/n)(?:\s*[:=#]\s*|\s+)([A-Za-z0-9][A-Za-z0-9_-]{2,40})/i,
    /\bserial\s*[:=#]\s*([A-Za-z0-9][A-Za-z0-9_-]{2,40})/i,
    /\b(SN-[A-Za-z0-9][A-Za-z0-9_-]{1,40})\b/i,
  ]);

  const supplierId = matchFirst(text, [
    /\b(?:supplier|vendor)\s*(?:id|code|no|num|#)(?:\s*[:=#]\s*|\s+)([A-Za-z0-9][A-Za-z0-9_-]{2,40})/i,
    /\b(?:supplier|vendor)\s*[:=#]\s*([A-Za-z0-9][A-Za-z0-9_-]{2,40})/i,
    /\b(SUP-[A-Za-z0-9][A-Za-z0-9_-]{1,40})\b/i,
  ]);

  const partNumber = matchFirst(text, [
    /\b(?:part\s*(?:no|num|number|id|#)|p\/n)(?:\s*[:=#]\s*|\s+)([A-Za-z0-9][A-Za-z0-9_-]{2,40})/i,
    /\bpart\s*[:=#]\s*([A-Za-z0-9][A-Za-z0-9_-]{2,40})/i,
    /\b((?:PN|HYD|ACT|SNS|PMP|VLV)-[A-Za-z0-9][A-Za-z0-9_-]{1,40})\b/i,
  ]);

  const batchCode = matchFirst(text, [
    /\b(?:batch|lot)\s*(?:code|no|num|id|#)(?:\s*[:=#]\s*|\s+)([A-Za-z0-9][A-Za-z0-9_-]{2,40})/i,
    /\b(?:batch|lot)\s*[:=#]\s*([A-Za-z0-9][A-Za-z0-9_-]{2,40})/i,
    /\b((?:BATCH|LOT)-[A-Za-z0-9][A-Za-z0-9_-]{1,40})\b/i,
  ]);

  const lotExpiryDate = matchFirst(text, [
    /\b(?:exp(?:iry|ires|iration)?(?:\s*date)?|shelf[\s-]*life)(?:\s*[:=#]\s*|\s+)(\d{4}-\d{2}-\d{2})\b/i,
  ]);

  const matchedFields: string[] = [];
  if (partNumber) matchedFields.push('partNumber');
  if (serialNumber) matchedFields.push('serialNumber');
  if (supplierId) matchedFields.push('supplierId');
  if (batchCode) matchedFields.push('batchCode');
  if (lotExpiryDate) matchedFields.push('lotExpiryDate');

  return {
    partNumber,
    serialNumber,
    supplierId,
    batchCode,
    lotExpiryDate,
    matchedFields,
    hasActionableClaim: Boolean(serialNumber || supplierId || batchCode),
  };
}
