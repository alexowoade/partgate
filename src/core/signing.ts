import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign,
  verify,
} from 'node:crypto';

export interface ReceiptSignature {
  algorithm: 'Ed25519';
  keyId: string;
  value: string;
}

export interface SitePublicKeyInfo {
  algorithm: 'Ed25519';
  keyId: string;
  publicKeyPem: string;
  createdAt: string;
}

export interface GeneratedKeyPair extends SitePublicKeyInfo {
  privateKeyPem: string;
}

export interface SignableReceiptFields {
  sequenceNumber: number;
  previousReceiptHash: string;
  sha256: string;
  chainHash: string;
}

export function computeKeyId(publicKeyPem: string): string {
  const der = createPublicKey(publicKeyPem).export({ type: 'spki', format: 'der' });
  const digest = createHash('sha256').update(der).digest('hex');
  return `ed25519:${digest.slice(0, 16)}`;
}

export function generateSiteSigningKeyPair(now = new Date().toISOString()): GeneratedKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  return {
    algorithm: 'Ed25519',
    keyId: computeKeyId(publicKey),
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
    createdAt: now,
  };
}

export function canonicalSignatureInput(entry: SignableReceiptFields): string {
  return [
    'partgate:ed25519:v1',
    String(entry.sequenceNumber),
    entry.previousReceiptHash,
    entry.sha256,
    entry.chainHash,
  ].join('|');
}

export function signChainedReceipt(
  entry: SignableReceiptFields,
  privateKeyPem: string,
  keyId: string
): ReceiptSignature {
  const sig = sign(
    null,
    Buffer.from(canonicalSignatureInput(entry), 'utf8'),
    createPrivateKey(privateKeyPem)
  );
  return {
    algorithm: 'Ed25519',
    keyId,
    value: sig.toString('base64'),
  };
}

export function verifyReceiptSignature(
  entry: SignableReceiptFields & { signature?: ReceiptSignature },
  publicKeyPem: string
): { valid: boolean; reason?: string } {
  if (!entry.signature) {
    return { valid: false, reason: 'MISSING_SIGNATURE' };
  }
  if (entry.signature.algorithm !== 'Ed25519') {
    return { valid: false, reason: `UNSUPPORTED_ALGORITHM:${entry.signature.algorithm}` };
  }
  try {
    const pinnedKeyId = computeKeyId(publicKeyPem);
    if (entry.signature.keyId !== pinnedKeyId) {
      return {
        valid: false,
        reason: `KEY_ID_MISMATCH: expected ${pinnedKeyId}, got ${entry.signature.keyId}`,
      };
    }
    const ok = verify(
      null,
      Buffer.from(canonicalSignatureInput(entry), 'utf8'),
      createPublicKey(publicKeyPem),
      Buffer.from(entry.signature.value, 'base64')
    );
    return ok ? { valid: true } : { valid: false, reason: 'INVALID_ED25519_SIGNATURE' };
  } catch (err: unknown) {
    return {
      valid: false,
      reason: `SIGNATURE_VERIFY_ERROR:${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
