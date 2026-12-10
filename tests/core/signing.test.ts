import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendToReceiptChain, buildReceiptProof, generateReceipt } from '../../src/core/receipt';
import {
  generateSiteSigningKeyPair,
  signChainedReceipt,
  verifyReceiptSignature,
} from '../../src/core/signing';

const sampleReceipt = {
  sequenceNumber: 1,
  previousReceiptHash: 'GENESIS',
  sha256: 'a'.repeat(64),
  chainHash: 'b'.repeat(64),
};

describe('Ed25519 site receipt signing', () => {
  it('verifies a validly signed receipt against the site public key', () => {
    const shopKey = generateSiteSigningKeyPair('2026-12-10T00:00:00.000Z');
    const signature = signChainedReceipt(sampleReceipt, shopKey.privateKeyPem, shopKey.keyId);
    const result = verifyReceiptSignature({ ...sampleReceipt, signature }, shopKey.publicKeyPem);
    expect(result).toEqual({ valid: true });
  });

  it('rejects a receipt modified after signing', () => {
    const shopKey = generateSiteSigningKeyPair();
    const signature = signChainedReceipt(sampleReceipt, shopKey.privateKeyPem, shopKey.keyId);
    const tampered = { ...sampleReceipt, sha256: 'c'.repeat(64), signature };
    const result = verifyReceiptSignature(tampered, shopKey.publicKeyPem);
    expect(result.valid).toBe(false);
    expect(result.reason).toBe('INVALID_ED25519_SIGNATURE');
  });

  it('rejects a self-consistent bundle forged with an attacker key', () => {
    const shopKey = generateSiteSigningKeyPair();
    const attackerKey = generateSiteSigningKeyPair();
    const forgedSig = signChainedReceipt(sampleReceipt, attackerKey.privateKeyPem, attackerKey.keyId);
    const result = verifyReceiptSignature({ ...sampleReceipt, signature: forgedSig }, shopKey.publicKeyPem);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/^KEY_ID_MISMATCH/);
  });

  it('rejects unsigned receipts in strict verification mode', () => {
    const shopKey = generateSiteSigningKeyPair();
    const result = verifyReceiptSignature(sampleReceipt, shopKey.publicKeyPem);
    expect(result).toEqual({ valid: false, reason: 'MISSING_SIGNATURE' });
  });

  it('verifies a signed receipt proof via CLI --public-key and rejects a forged attacker bundle', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'partgate-sign-cli-'));
    try {
      const shopKey = generateSiteSigningKeyPair('2026-12-10T00:00:00.000Z');
      const attackerKey = generateSiteSigningKeyPair('2026-12-10T00:00:00.000Z');
      const pemPath = path.join(tmp, 'shop.pem');
      fs.writeFileSync(pemPath, shopKey.publicKeyPem, 'utf8');

      const base = generateReceipt({
        version: '1.0',
        issueKey: 'REP-1',
        partNumber: 'HYD-VALVE-44',
        serialNumber: 'SN-1001',
        supplierId: 'SUP-OEM-01',
        batchCode: 'BATCH-2026-Q4',
        installerAccountId: 'acct-installer',
        approverAccountId: 'acct-qa-lead',
        evaluatedAt: '2026-12-10T00:00:00.000Z',
      });

      // Genuine shop-signed proof
      const { chain: shopChain, entry: shopEntry } = appendToReceiptChain([], base);
      shopEntry.signature = signChainedReceipt(shopEntry, shopKey.privateKeyPem, shopKey.keyId);
      const validProof = buildReceiptProof(shopChain, 'REP-1', 'Shop', '2026-12-10T00:00:00.000Z', {
        algorithm: 'Ed25519',
        keyId: shopKey.keyId,
        publicKeyPem: shopKey.publicKeyPem,
        createdAt: shopKey.createdAt,
      });
      const validPath = path.join(tmp, 'valid-proof.json');
      fs.writeFileSync(validPath, JSON.stringify(validProof, null, 2), 'utf8');

      const stdout = execFileSync(
        process.execPath,
        [path.resolve('scripts/verify-pack.mjs'), validPath, '--public-key', pemPath],
        { encoding: 'utf8' }
      );
      expect(stdout).toContain('VERIFIED_PINNED');
      expect(stdout).toContain('STATUS: VALID');

      // Forged self-consistent proof minted from scratch with attacker key
      const { chain: forgedChain, entry: forgedEntry } = appendToReceiptChain([], base);
      forgedEntry.signature = signChainedReceipt(
        forgedEntry,
        attackerKey.privateKeyPem,
        attackerKey.keyId
      );
      const forgedProof = buildReceiptProof(
        forgedChain,
        'REP-1',
        'Fake Shop',
        '2026-12-10T00:00:00.000Z',
        {
          algorithm: 'Ed25519',
          keyId: attackerKey.keyId,
          publicKeyPem: attackerKey.publicKeyPem,
          createdAt: attackerKey.createdAt,
        }
      );
      const forgedPath = path.join(tmp, 'forged-proof.json');
      fs.writeFileSync(forgedPath, JSON.stringify(forgedProof, null, 2), 'utf8');

      let failed = false;
      try {
        execFileSync(
          process.execPath,
          [path.resolve('scripts/verify-pack.mjs'), forgedPath, '--public-key', pemPath],
          { encoding: 'utf8', stdio: 'pipe' }
        );
      } catch (err: any) {
        failed = true;
        expect(String(err.stderr)).toContain('KEY_ID_MISMATCH');
        expect(String(err.stderr)).toContain('TAMPER DETECTED');
      }
      expect(failed).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
