import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GENESIS_HASH,
  appendToReceiptChain,
  buildAuditEvidencePack,
  generateReceipt,
  verifyReceipt,
  verifyReceiptChain,
} from '../../src/core/receipt';
import type { ChainedReceipt, ReceiptPayload } from '../../src/core/types';

function makePayload(issueKey: string, serialNumber: string): ReceiptPayload {
  return {
    version: '1.0',
    issueKey,
    partNumber: 'HYD-VALVE-44',
    serialNumber,
    supplierId: 'SUP-OEM-01',
    batchCode: 'BATCH-2026-Q3',
    installerAccountId: 'acct-1',
    approverAccountId: 'acct-2',
    evaluatedAt: '2026-12-09T10:00:00.000Z',
  };
}

describe('Append-only SHA-256 receipt hash chain & offline CLI verifier', () => {
  it('starts an empty chain cleanly at GENESIS', () => {
    const res = verifyReceiptChain([]);
    expect(res.valid).toBe(true);
    expect(res.length).toBe(0);
    expect(res.headChainHash).toBe(GENESIS_HASH);
  });

  it('links multiple receipts sequentially from GENESIS', () => {
    let chain: ChainedReceipt[] = [];
    const r1 = appendToReceiptChain(chain, generateReceipt(makePayload('REP-1', 'SN-001')));
    chain = r1.chain;
    const r2 = appendToReceiptChain(chain, generateReceipt(makePayload('REP-2', 'SN-002')));
    chain = r2.chain;
    const r3 = appendToReceiptChain(chain, generateReceipt(makePayload('REP-3', 'SN-003')));
    chain = r3.chain;

    expect(r1.entry.sequenceNumber).toBe(1);
    expect(r1.entry.previousReceiptHash).toBe(GENESIS_HASH);
    expect(r2.entry.previousReceiptHash).toBe(r1.entry.chainHash);
    expect(r3.entry.previousReceiptHash).toBe(r2.entry.chainHash);

    const verified = verifyReceiptChain(chain);
    expect(verified.valid).toBe(true);
    expect(verified.length).toBe(3);
    expect(verified.headChainHash).toBe(r3.entry.chainHash);
  });

  it('is idempotent when re-committing the exact same receipt', () => {
    const receipt = generateReceipt(makePayload('REP-1', 'SN-001'));
    const first = appendToReceiptChain([], receipt);
    const second = appendToReceiptChain(first.chain, receipt);
    expect(second.appended).toBe(false);
    expect(second.chain.length).toBe(1);
  });

  it('detects payload tampering in the middle of the chain and pinpoints sequence #2', () => {
    let chain: ChainedReceipt[] = [];
    chain = appendToReceiptChain(chain, generateReceipt(makePayload('REP-1', 'SN-001'))).chain;
    chain = appendToReceiptChain(chain, generateReceipt(makePayload('REP-2', 'SN-002'))).chain;
    chain = appendToReceiptChain(chain, generateReceipt(makePayload('REP-3', 'SN-003'))).chain;

    const tampered: ChainedReceipt[] = JSON.parse(JSON.stringify(chain));
    tampered[1].payload.supplierId = 'SUP-BAD-99';

    const res = verifyReceiptChain(tampered);
    expect(res.valid).toBe(false);
    expect(res.brokenAtSequence).toBe(2);
    expect(res.errors.length).toBeGreaterThan(0);
  });

  it('detects silent deletion of an intermediate receipt', () => {
    let chain: ChainedReceipt[] = [];
    chain = appendToReceiptChain(chain, generateReceipt(makePayload('REP-1', 'SN-001'))).chain;
    chain = appendToReceiptChain(chain, generateReceipt(makePayload('REP-2', 'SN-002'))).chain;
    chain = appendToReceiptChain(chain, generateReceipt(makePayload('REP-3', 'SN-003'))).chain;

    const pruned = [chain[0], chain[2]];
    const res = verifyReceiptChain(pruned);
    expect(res.valid).toBe(false);
    expect(res.brokenAtSequence).toBe(2);
  });

  it('verifies legacy v1.0 insertion-order receipts stored prior to v3', () => {
    const payload = makePayload('REP-LEGACY', 'SN-OLD-1');
    const legacyCanonical = JSON.stringify({
      version: payload.version,
      issueKey: payload.issueKey,
      partNumber: payload.partNumber,
      serialNumber: payload.serialNumber,
      supplierId: payload.supplierId,
      batchCode: payload.batchCode,
      installerAccountId: payload.installerAccountId,
      approverAccountId: payload.approverAccountId,
      evaluatedAt: payload.evaluatedAt,
    });
    const legacyHash = createHash('sha256').update(legacyCanonical, 'utf8').digest('hex');
    expect(verifyReceipt({ payload, sha256: legacyHash })).toBe(true);
  });

  it('matches scripts/verify-pack.mjs offline CLI verifier for valid and tampered packs', () => {
    let chain: ChainedReceipt[] = [];
    chain = appendToReceiptChain(chain, generateReceipt(makePayload('REP-1', 'SN-001'))).chain;
    chain = appendToReceiptChain(chain, generateReceipt(makePayload('REP-2', 'SN-002'))).chain;

    const pack = buildAuditEvidencePack(chain, 'one-atlas-kjku.atlassian.net');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partgate-pack-'));
    const validFile = path.join(tmpDir, 'valid.json');
    const tamperedFile = path.join(tmpDir, 'tampered.json');

    fs.writeFileSync(validFile, JSON.stringify(pack, null, 2));
    const out = execFileSync('node', ['scripts/verify-pack.mjs', validFile], { encoding: 'utf8' });
    expect(out).toContain('STATUS: VALID');

    const badPack = JSON.parse(JSON.stringify(pack));
    badPack.receipts[0].payload.serialNumber = 'SN-FORGED';
    fs.writeFileSync(tamperedFile, JSON.stringify(badPack, null, 2));

    let failed = false;
    try {
      execFileSync('node', ['scripts/verify-pack.mjs', tamperedFile], { stdio: 'pipe' });
    } catch {
      failed = true;
    }
    expect(failed).toBe(true);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
