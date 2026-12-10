import { normalizeCode } from '../core/gate';
import type { ChainedReceipt } from '../core/types';
import { addComment, code, doc, paragraph, strong } from './jira';
import { getWitnessCommentHash, saveWitnessCommentHash } from './storage';

/**
 * Anchors a newly minted chained receipt into the Jira issue's comment history.
 * This is an independent witness outside Forge storage: if app storage were ever rewritten,
 * the chain hash recorded on closed tickets would expose the fork.
 *
 * Posted as the app on purpose: the certificate is the app's attestation, not a user statement.
 */
export async function stampVerificationCertificate(
  issueKey: string,
  receipt: ChainedReceipt
): Promise<{ posted: boolean; skipped?: boolean; error?: string }> {
  const normalizedKey = normalizeCode(issueKey);
  try {
    const lastHash = await getWitnessCommentHash(normalizedKey);
    if (lastHash === receipt.chainHash) {
      return { posted: false, skipped: true };
    }

    const p = receipt.payload;
    const result = await addComment(
      'app',
      normalizedKey,
      doc(
        paragraph(strong(`PartGate Witness Certificate: Receipt #${receipt.sequenceNumber}`)),
        paragraph(
          `Part ${p.partNumber} | Serial ${p.serialNumber} | Supplier ${p.supplierId} | Batch ${p.batchCode}${
            p.lotExpiryDate ? ` | Lot expiry ${p.lotExpiryDate}` : ''
          } | Verified ${p.evaluatedAt}`
        ),
        paragraph(
          code(
            `payloadSha256=${receipt.sha256} prev=${receipt.previousReceiptHash} chainHash=${receipt.chainHash}`
          )
        ),
        paragraph(
          'Verify offline: export the Audit Evidence Pack from PartGate Fleet Command, then run node scripts/verify-pack.mjs audit-pack.json --public-key shop.pem (shop.pem is the site Ed25519 public key from PartGate Admin & Demo)'
        )
      )
    );

    if (!result.ok) {
      return { posted: false, error: result.error };
    }

    await saveWitnessCommentHash(normalizedKey, receipt.chainHash);
    return { posted: true };
  } catch (err: unknown) {
    return { posted: false, error: err instanceof Error ? err.message : String(err) };
  }
}
