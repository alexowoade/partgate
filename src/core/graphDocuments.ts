import type { ChainedReceipt, RecallBlastRadius } from './types';

/*
 * Builders for the Teamwork Graph documents PartGate publishes through its graph:connector.
 *
 * Visibility model: PartGate has no end-user OAuth to a separate system, so per the connector docs every
 * object is scoped to the Atlassian workspace (everyone on the site). To keep that safe:
 *   - only receipts from projects a Jira admin explicitly opted in are published;
 *   - documents never contain account IDs, ticket summaries, or descriptions;
 *   - recall advisories only name repairs from opted-in projects.
 * The connector therefore declares replicatesPermissions: false.
 */

export const RECEIPT_DOC_PREFIX = 'partgate-receipt-';
export const RECALL_DOC_PREFIX = 'partgate-recall-';

export interface GraphDocument {
  schemaVersion: string;
  id: string;
  updateSequenceNumber: number;
  displayName: string;
  description: string;
  url: string;
  createdAt: string;
  lastUpdatedAt: string;
  permissions: Array<{ accessControls: Array<{ principals: Array<{ type: 'ATLASSIAN_WORKSPACE' }> }> }>;
  associations?: {
    lastUpdatedAt: string;
    set: Array<{ associationType: 'issueIdOrKeys'; values: string[] }>;
  };
  'atlassian:document': {
    type: { category: 'DOCUMENT'; mimeType: string };
    content: { mimeType: string; text: string };
    labels: string[];
  };
}

const WORKSPACE_ONLY = [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' as const }] }] }];
const MAX_ASSOCIATIONS = 500;

const label = (value: string) => value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').slice(0, 64);

export const receiptDocumentId = (receipt: ChainedReceipt) => `${RECEIPT_DOC_PREFIX}${receipt.sequenceNumber}`;

export const recallDocumentId = (type: 'BATCH' | 'SUPPLIER', value: string) =>
  `${RECALL_DOC_PREFIX}${type.toLowerCase()}-${label(value)}`;

export function buildReceiptDocument(receipt: ChainedReceipt, siteBaseUrl: string): GraphDocument {
  const p = receipt.payload;
  const verifiedOn = p.evaluatedAt.slice(0, 10);
  const text = [
    `PartGate verified repair receipt #${receipt.sequenceNumber}`,
    `Jira work item: ${p.issueKey}`,
    `Part number: ${p.partNumber}`,
    `Serial number: ${p.serialNumber}`,
    `Supplier: ${p.supplierId}`,
    `Batch: ${p.batchCode}`,
    ...(p.lotExpiryDate ? [`Lot expiry: ${p.lotExpiryDate}`] : []),
    `Verified at: ${p.evaluatedAt}`,
    'Checks passed: serial not reused, supplier approved, batch not quarantined, lot in date, independent second-person sign-off.',
    `Payload SHA-256: ${receipt.sha256}`,
    `Chain hash: ${receipt.chainHash}`,
    `Previous link: ${receipt.previousReceiptHash}`,
    'Verify offline with node scripts/verify-pack.mjs and a receipt proof or audit pack exported from PartGate.',
  ].join('\n');

  return {
    schemaVersion: '2.0',
    id: receiptDocumentId(receipt),
    updateSequenceNumber: receipt.sequenceNumber,
    displayName: `Verified repair ${p.issueKey}: ${p.partNumber} serial ${p.serialNumber}`,
    description: `Part ${p.partNumber} serial ${p.serialNumber} from ${p.supplierId}, batch ${p.batchCode}, installed and verified on ${p.issueKey} (${verifiedOn}). PartGate receipt #${receipt.sequenceNumber}.`,
    url: `${siteBaseUrl.replace(/\/$/, '')}/browse/${encodeURIComponent(p.issueKey)}`,
    createdAt: p.evaluatedAt,
    lastUpdatedAt: p.evaluatedAt,
    permissions: WORKSPACE_ONLY,
    associations: {
      lastUpdatedAt: p.evaluatedAt,
      set: [{ associationType: 'issueIdOrKeys', values: [p.issueKey] }],
    },
    'atlassian:document': {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text },
      labels: ['partgate', 'verified-repair', label(p.serialNumber), label(p.partNumber), label(p.supplierId), label(p.batchCode)],
    },
  };
}

/**
 * A recall advisory for an active batch quarantine or flagged supplier. The blast radius passed in
 * must already be limited to repairs in opted-in projects.
 */
export function buildRecallDocument(options: {
  blast: RecallBlastRadius;
  siteBaseUrl: string;
  issuedAt: string;
  updateSequenceNumber: number;
}): GraphDocument {
  const { blast, siteBaseUrl, issuedAt } = options;
  const { type, value, reason } = blast.target;
  const keys = blast.impactedItems.map((i) => i.issueKey).slice(0, MAX_ASSOCIATIONS);
  const base = siteBaseUrl.replace(/\/$/, '');
  const url =
    keys.length > 0 ? `${base}/issues/?jql=${encodeURIComponent(`key in (${keys.join(',')}) ORDER BY key`)}` : `${base}/jira`;

  const lines = blast.impactedItems.map(
    (i) =>
      `- ${i.issueKey}: ${i.partNumber} serial ${i.serialNumber}, ${
        i.state === 'CLOSED_VERIFIED' ? 'already installed (field recall)' : 'open repair, now blocked before install'
      }`
  );
  const text = [
    `PartGate recall advisory: ${type.toLowerCase()} ${value}`,
    `Reason: ${reason}`,
    `Issued: ${issuedAt}`,
    `Parts already installed: ${blast.closedFieldRecallsCount}`,
    `Open repairs blocked before install: ${blast.openBlockedRepairsCount}`,
    ...(lines.length > 0 ? ['Impacted repairs:', ...lines] : ['No repairs in published projects are impacted.']),
    'PartGate hard-blocks any repair using this ' +
      (type === 'BATCH' ? 'batch' : 'supplier') +
      ' from closing until the quarantine is cleared.',
  ].join('\n');

  return {
    schemaVersion: '2.0',
    id: recallDocumentId(type, value),
    updateSequenceNumber: options.updateSequenceNumber,
    displayName: `Recall advisory: ${type === 'BATCH' ? 'batch' : 'supplier'} ${value}`,
    description: `${reason}. ${blast.closedFieldRecallsCount} installed part(s) to inspect, ${blast.openBlockedRepairsCount} open repair(s) blocked.`,
    url,
    createdAt: issuedAt,
    lastUpdatedAt: issuedAt,
    permissions: WORKSPACE_ONLY,
    ...(keys.length > 0
      ? { associations: { lastUpdatedAt: issuedAt, set: [{ associationType: 'issueIdOrKeys' as const, values: keys }] } }
      : {}),
    'atlassian:document': {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text },
      labels: ['partgate', 'recall-advisory', label(value), type.toLowerCase()],
    },
  };
}
