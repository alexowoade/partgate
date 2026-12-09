import { describe, expect, it } from 'vitest';
import { extractClaimFromText } from '../../src/core/parser';

describe('Deterministic repair note parser', () => {
  it('extracts labeled part, serial, supplier, batch, and expiry from messy notes', () => {
    const note =
      'Swapped valve on Bay 4. Part: HYD-VALVE-44, S/N: SN-7788-A, Vendor: SUP-OEM-01; Lot # BATCH-2026-Q4. Expiry: 2027-03-15.';
    const parsed = extractClaimFromText(note);
    expect(parsed.partNumber).toBe('HYD-VALVE-44');
    expect(parsed.serialNumber).toBe('SN-7788-A');
    expect(parsed.supplierId).toBe('SUP-OEM-01');
    expect(parsed.batchCode).toBe('BATCH-2026-Q4');
    expect(parsed.lotExpiryDate).toBe('2027-03-15');
    expect(parsed.hasActionableClaim).toBe(true);
  });

  it('extracts unlabeled standard prefixes directly from Jira summaries', () => {
    const summary = '[PartGate Demo] Actuator Swap ACT-900 using SN-USED-001 from SUP-BAD-99 (LOT-99X)';
    const parsed = extractClaimFromText(summary);
    expect(parsed.partNumber).toBe('ACT-900');
    expect(parsed.serialNumber).toBe('SN-USED-001');
    expect(parsed.supplierId).toBe('SUP-BAD-99');
    expect(parsed.batchCode).toBe('LOT-99X');
    expect(parsed.hasActionableClaim).toBe(true);
  });

  it('ignores ordinary non-repair Jira tickets cleanly', () => {
    const parsed = extractClaimFromText('Update quarterly budget slide deck before Friday meeting.');
    expect(parsed.hasActionableClaim).toBe(false);
    expect(parsed.matchedFields).toEqual([]);
  });

  it('strips trailing punctuation and normalizes lowercase tokens', () => {
    const parsed = extractClaimFromText('Installed sn-clean-42 from sup-oem-01, batch-99.');
    expect(parsed.serialNumber).toBe('SN-CLEAN-42');
    expect(parsed.supplierId).toBe('SUP-OEM-01');
    expect(parsed.batchCode).toBe('BATCH-99');
  });
});

describe('Parser false-positive guard', () => {
  it('does not misread PartGate titles or plain English prose as part/supplier/serial tokens', () => {
    const parsed = extractClaimFromText(
      '[PartGate Demo] Replace faulty part from vendor before serial check on batch line'
    );
    expect(parsed.partNumber).toBeUndefined();
    expect(parsed.serialNumber).toBeUndefined();
    expect(parsed.supplierId).toBeUndefined();
    expect(parsed.batchCode).toBeUndefined();
    expect(parsed.hasActionableClaim).toBe(false);
  });
});
