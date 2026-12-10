const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function normalizeCode(value: string): string {
  return String(value ?? '').trim().toUpperCase();
}

/** Empty batch codes are stored and hashed as 'N/A' so every code path agrees. */
export function normalizeBatchCode(value?: string | null): string {
  const normalized = normalizeCode(value ?? '');
  return normalized || 'N/A';
}

export function isValidIsoDate(dateStr: string): boolean {
  if (!ISO_DATE_RE.test(dateStr)) return false;
  const parsed = new Date(`${dateStr}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === dateStr;
}
