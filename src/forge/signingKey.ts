import { createPublicKey } from 'node:crypto';
import { kvs } from '@forge/kvs';
import {
  computeKeyId,
  generateSiteSigningKeyPair,
  type SitePublicKeyInfo,
} from '../core/signing';

const PRIVATE_KEY_SECRET = 'partgate:signing:private-key:v1';

interface StoredPrivateKey {
  algorithm: 'Ed25519';
  keyId: string;
  privateKeyPem: string;
  createdAt: string;
}

export async function getOrCreateSiteSigningKey(): Promise<StoredPrivateKey> {
  const existing = await kvs.getSecret<StoredPrivateKey>(PRIVATE_KEY_SECRET);
  if (existing?.privateKeyPem) {
    return existing;
  }

  const fresh = generateSiteSigningKeyPair();
  const secretPayload: StoredPrivateKey = {
    algorithm: 'Ed25519',
    keyId: fresh.keyId,
    privateKeyPem: fresh.privateKeyPem,
    createdAt: fresh.createdAt,
  };

  try {
    await kvs.setSecret(PRIVATE_KEY_SECRET, secretPayload, {
      keyPolicy: 'FAIL_IF_EXISTS',
    });
    return secretPayload;
  } catch {
    const winner = await kvs.getSecret<StoredPrivateKey>(PRIVATE_KEY_SECRET);
    if (!winner?.privateKeyPem) {
      throw new Error('PartGate: Failed to initialize site Ed25519 signing key.');
    }
    return winner;
  }
}

export async function getSitePublicKeyInfo(): Promise<SitePublicKeyInfo> {
  const secret = await getOrCreateSiteSigningKey();
  const publicKeyPem = createPublicKey(secret.privateKeyPem)
    .export({ type: 'spki', format: 'pem' })
    .toString();
  return {
    algorithm: 'Ed25519',
    keyId: computeKeyId(publicKeyPem),
    publicKeyPem,
    createdAt: secret.createdAt,
  };
}
