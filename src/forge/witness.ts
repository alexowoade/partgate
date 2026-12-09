import api, { route } from '@forge/api';
import { normalizeCode } from '../core/gate';
import type { ChainedReceipt } from '../core/types';
import { getWitnessCommentHash, saveWitnessCommentHash } from './storage';

/**
 * Anchors a newly minted chained receipt into Jira's native issue comment history.
 * This creates an independent external witness outside Forge KVS: even if app storage
 * were rewritten, the anchored chainHash on closed Jira tickets exposes any fork.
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
    const res = await api
      .asApp()
      .requestJira(route`/rest/api/3/issue/${normalizedKey}/comment`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          body: {
            type: 'doc',
            version: 1,
            content: [
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: `PartGate Cryptographic Witness Certificate — Receipt #${receipt.sequenceNumber}`,
                    marks: [{ type: 'strong' }],
                  },
                ],
              },
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: `Part: ${p.partNumber} | Serial: ${p.serialNumber} | Supplier: ${p.supplierId} | Batch: ${p.batchCode}${
                      p.lotExpiryDate ? ` | Lot Expiry: ${p.lotExpiryDate}` : ''
                    } | Verified At: ${p.evaluatedAt}`,
                  },
                ],
              },
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: `Payload SHA-256: ${receipt.sha256} | Prev Link: ${receipt.previousReceiptHash} | Chain Hash: ${receipt.chainHash}`,
                    marks: [{ type: 'code' }],
                  },
                ],
              },
              {
                type: 'paragraph',
                content: [
                  {
                    type: 'text',
                    text: 'Independent Offline Verification: Export Audit Evidence Pack from PartGate Fleet Command and run: node scripts/verify-pack.mjs audit-pack.json',
                  },
                ],
              },
            ],
          },
        }),
      });

    if (!res.ok) {
      const detail = await res.text();
      return { posted: false, error: `HTTP ${res.status}: ${detail.slice(0, 120)}` };
    }

    await saveWitnessCommentHash(normalizedKey, receipt.chainHash);
    return { posted: true };
  } catch (err: unknown) {
    return { posted: false, error: err instanceof Error ? err.message : String(err) };
  }
}
