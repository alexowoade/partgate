import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { graph, types } from '@forge/teamwork-graph';
import {
  buildRecallDocument,
  buildReceiptDocument,
  RECALL_DOC_PREFIX,
  RECEIPT_DOC_PREFIX,
  recallDocumentId,
  receiptDocumentId,
  type GraphDocument,
} from '../core/graphDocuments';
import { normalizeCode } from '../core/gate';
import { computeRecallBlastRadius } from '../core/recall';
import type { AppSettings, ChainedReceipt, RecallBlastRadius } from '../core/types';
import { projectKeyOf } from './authz';
import {
  getAllPartClaims,
  getQuarantinedBatches,
  getReceiptChain,
  getSerialLedger,
  getSettings,
  getSuppliers,
} from './storage';

/*
 * PartGate's Teamwork Graph connector (graph:connector).
 *
 * Writes PartGate's own Forge-stored records into Teamwork Graph as Document objects so they show
 * up in Rovo Search and Rovo Chat and are linked to their Jira work items:
 *   - one document per verified repair receipt (append-only, like the hash chain)
 *   - one document per active recall advisory (batch quarantine or flagged supplier)
 *
 * Everything is opt-in and non-blocking. Nothing is published until a site admin clicks Connect in
 * Atlassian Administration AND a Jira admin opts specific projects in on the PartGate admin page.
 * Publishing never throws into the caller: the validator, panel, and Fleet Command keep working when
 * the connector is off or Teamwork Graph is unavailable.
 */

const CONNECTION_KEY = 'partgate:twg:connection';
const SITE_KEY = 'partgate:twg:site';
const PUBLISHED_PREFIX = 'partgate:twg:published:';
const OBJECT_TYPE = 'atlassian:document';
const BATCH_SIZE = 100;

interface ConnectionRecord {
  connectionId: string;
  name: string;
  connectedAt: string;
}

interface PublishedRecord {
  kind: 'receipt' | 'recall';
  issueKeys: string[];
  publishedAt: string;
}

export interface PublishResult {
  published: number;
  deleted: number;
  skipped: string[];
  errors: string[];
}

const emptyResult = (): PublishResult => ({ published: 0, deleted: 0, skipped: [], errors: [] });

// ---------------------------------------------------------------------------
// Connection lifecycle
// ---------------------------------------------------------------------------

export async function getConnection(): Promise<ConnectionRecord | null> {
  return (await kvs.get<ConnectionRecord>(CONNECTION_KEY)) ?? null;
}

interface ConnectionChangeEvent {
  action?: 'CREATED' | 'UPDATED' | 'DELETED';
  name?: string;
  connectionId?: string;
}

/** Handler for datasource.onConnectionChange. Called when an admin connects, edits, or disconnects. */
export async function onConnectionChange(event: { body?: ConnectionChangeEvent } & ConnectionChangeEvent) {
  const change: ConnectionChangeEvent = event?.body ?? event ?? {};
  const action = change.action;

  if (action === 'DELETED') {
    // Atlassian deletes the ingested data itself. Forget our side so a reconnect re-publishes cleanly.
    await kvs.delete(CONNECTION_KEY);
    const published = await listPublished();
    await Promise.all(published.map((p) => kvs.delete(`${PUBLISHED_PREFIX}${p.id}`)));
    console.log(`[PartGate connector] Disconnected; cleared ${published.length} publish markers.`);
    return { success: true };
  }

  if ((action === 'CREATED' || action === 'UPDATED') && change.connectionId) {
    await kvs.set(CONNECTION_KEY, {
      connectionId: change.connectionId,
      name: change.name ?? 'PartGate',
      connectedAt: new Date().toISOString(),
    } satisfies ConnectionRecord);
    const result = await syncAll();
    console.log(
      `[PartGate connector] ${action}: published ${result.published}, deleted ${result.deleted}, ${result.errors.length} error(s).`
    );
  }
  return { success: true };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function siteBaseUrl(): Promise<string> {
  const cached = await kvs.get<string>(SITE_KEY);
  if (cached) return cached;
  const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Could not read the site URL (HTTP ${res.status}).`);
  const info = (await res.json()) as { baseUrl?: string };
  if (!info.baseUrl) throw new Error('The site URL is missing from serverInfo.');
  await kvs.set(SITE_KEY, info.baseUrl);
  return info.baseUrl;
}

function publishableProjects(settings: AppSettings): Set<string> {
  // Both the project list and the admin's acknowledgement are required.
  if (!settings.graphPublishAcknowledgedAt) return new Set();
  return new Set((settings.graphPublishProjectKeys ?? []).map(normalizeCode));
}

async function listPublished(): Promise<Array<{ id: string; record: PublishedRecord }>> {
  const out: Array<{ id: string; record: PublishedRecord }> = [];
  let cursor: string | undefined;
  do {
    let q = kvs.query().where('key', { condition: 'BEGINS_WITH', values: [PUBLISHED_PREFIX] }).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany<PublishedRecord>();
    for (const item of page.results) out.push({ id: item.key.slice(PUBLISHED_PREFIX.length), record: item.value });
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

async function sendDocuments(
  connectionId: string,
  docs: Array<{ doc: GraphDocument; record: PublishedRecord }>,
  result: PublishResult
): Promise<void> {
  for (let i = 0; i < docs.length; i += BATCH_SIZE) {
    const batch = docs.slice(i, i + BATCH_SIZE);
    const response = await graph.setObjects({
      connectionId,
      objects: batch.map((d) => d.doc as unknown as types.DocumentObject),
      properties: { source: 'partgate' },
    });
    const idOf = (entityId: unknown): string =>
      typeof entityId === 'string'
        ? entityId
        : String((entityId as Record<string, string> | undefined)?.entityId ?? Object.values((entityId as object) ?? {})[0] ?? '');
    const rejected = new Set((response.results?.rejected ?? []).map((r) => idOf(r.key?.entityId)));
    if (!response.success) {
      result.errors.push(`Teamwork Graph rejected the batch: ${response.error ?? 'unknown error'}`);
      console.error('[PartGate connector] setObjects failed', { error: response.error, count: batch.length });
      continue;
    }
    for (const r of response.results?.rejected ?? []) {
      result.errors.push(`Rejected ${idOf(r.key?.entityId)}: ${(r.errors ?? []).map((e) => e.message).join('; ')}`);
    }
    for (const d of batch) {
      if (rejected.has(d.doc.id)) continue;
      await kvs.set(`${PUBLISHED_PREFIX}${d.doc.id}`, d.record);
      result.published++;
    }
  }
}

async function deleteDocuments(connectionId: string, ids: string[], result: PublishResult): Promise<void> {
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE);
    const response = await graph.deleteObjectsByExternalId({ connectionId, objectType: OBJECT_TYPE, externalIds: batch });
    if (!response.success) {
      result.errors.push(`Could not delete ${batch.length} document(s): ${response.error ?? 'unknown error'}`);
      continue;
    }
    await Promise.all(batch.map((id) => kvs.delete(`${PUBLISHED_PREFIX}${id}`)));
    result.deleted += batch.length;
  }
}

function limitBlastToProjects(blast: RecallBlastRadius, projects: Set<string>): RecallBlastRadius {
  const impactedItems = blast.impactedItems.filter((i) => projects.has(projectKeyOf(i.issueKey)));
  const closed = impactedItems.filter((i) => i.state === 'CLOSED_VERIFIED').length;
  return {
    ...blast,
    impactedItems,
    totalImpacted: impactedItems.length,
    closedFieldRecallsCount: closed,
    openBlockedRepairsCount: impactedItems.length - closed,
  };
}

async function activeRecallTargets(): Promise<Array<{ type: 'BATCH' | 'SUPPLIER'; value: string; reason: string; since: string }>> {
  const [batches, suppliers] = await Promise.all([getQuarantinedBatches(), getSuppliers()]);
  return [
    ...Object.values(batches)
      .filter((b) => b.status === 'QUARANTINED')
      .map((b) => ({ type: 'BATCH' as const, value: b.batchCode, reason: b.reason, since: b.quarantinedAt })),
    ...Object.values(suppliers)
      .filter((s) => s.status !== 'APPROVED')
      .map((s) => ({
        type: 'SUPPLIER' as const,
        value: s.supplierId,
        reason: s.reason ?? `Supplier ${s.status.toLowerCase()}`,
        since: new Date().toISOString(),
      })),
  ];
}

// ---------------------------------------------------------------------------
// Publishing (all functions are non-throwing)
// ---------------------------------------------------------------------------

/** Publishes one newly minted receipt. Called by the validator after a successful close. */
export async function publishReceipt(receipt: ChainedReceipt): Promise<PublishResult> {
  const result = emptyResult();
  try {
    const [connection, settings] = await Promise.all([getConnection(), getSettings()]);
    if (!connection) return { ...result, skipped: ['NOT_CONNECTED'] };
    if (!publishableProjects(settings).has(projectKeyOf(receipt.payload.issueKey))) {
      return { ...result, skipped: ['PROJECT_NOT_PUBLISHED'] };
    }
    const doc = buildReceiptDocument(receipt, await siteBaseUrl());
    await sendDocuments(
      connection.connectionId,
      [{ doc, record: { kind: 'receipt', issueKeys: [receipt.payload.issueKey], publishedAt: new Date().toISOString() } }],
      result
    );
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err));
    console.error(`[PartGate connector] publishReceipt: ${result.errors.at(-1)}`);
  }
  return result;
}

/**
 * Publishes or updates the advisory for one recall target, or deletes it when the recall is no
 * longer active (mirror semantics). Called by Fleet Command and the admin supplier editor.
 */
export async function syncRecallAdvisory(target: { type: 'BATCH' | 'SUPPLIER'; value: string }): Promise<PublishResult> {
  const result = emptyResult();
  try {
    const connection = await getConnection();
    if (!connection) return { ...result, skipped: ['NOT_CONNECTED'] };
    const id = recallDocumentId(target.type, normalizeCode(target.value));
    const active = (await activeRecallTargets()).find(
      (t) => t.type === target.type && normalizeCode(t.value) === normalizeCode(target.value)
    );

    if (!active) {
      if (await kvs.get(`${PUBLISHED_PREFIX}${id}`)) await deleteDocuments(connection.connectionId, [id], result);
      return result;
    }

    const [settings, claims, ledger, baseUrl] = await Promise.all([
      getSettings(),
      getAllPartClaims(),
      getSerialLedger(),
      siteBaseUrl(),
    ]);
    const blast = limitBlastToProjects(
      computeRecallBlastRadius({ type: active.type, value: active.value, reason: active.reason }, claims, ledger),
      publishableProjects(settings)
    );
    const doc = buildRecallDocument({ blast, siteBaseUrl: baseUrl, issuedAt: active.since, updateSequenceNumber: Date.now() });
    await sendDocuments(
      connection.connectionId,
      [{ doc, record: { kind: 'recall', issueKeys: blast.impactedItems.map((i) => i.issueKey), publishedAt: new Date().toISOString() } }],
      result
    );
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err));
    console.error(`[PartGate connector] syncRecallAdvisory: ${result.errors.at(-1)}`);
  }
  return result;
}

/**
 * Full mirror sync: publishes every receipt from opted-in projects and every active advisory, and
 * deletes anything published earlier that should no longer be visible (a project was opted out or a
 * recall was cleared).
 */
export async function syncAll(): Promise<PublishResult> {
  const result = emptyResult();
  try {
    const connection = await getConnection();
    if (!connection) return { ...result, skipped: ['NOT_CONNECTED'] };

    const [settings, chain, claims, ledger, published, targets, baseUrl] = await Promise.all([
      getSettings(),
      getReceiptChain(),
      getAllPartClaims(),
      getSerialLedger(),
      listPublished(),
      activeRecallTargets(),
      siteBaseUrl(),
    ]);
    const projects = publishableProjects(settings);
    const now = new Date().toISOString();

    const docs: Array<{ doc: GraphDocument; record: PublishedRecord }> = [];
    for (const receipt of chain) {
      if (!projects.has(projectKeyOf(receipt.payload.issueKey))) continue;
      docs.push({
        doc: buildReceiptDocument(receipt, baseUrl),
        record: { kind: 'receipt', issueKeys: [receipt.payload.issueKey], publishedAt: now },
      });
    }
    for (const t of targets) {
      const blast = limitBlastToProjects(
        computeRecallBlastRadius({ type: t.type, value: t.value, reason: t.reason }, claims, ledger),
        projects
      );
      docs.push({
        doc: buildRecallDocument({ blast, siteBaseUrl: baseUrl, issuedAt: t.since, updateSequenceNumber: Date.now() }),
        record: { kind: 'recall', issueKeys: blast.impactedItems.map((i) => i.issueKey), publishedAt: now },
      });
    }

    const wanted = new Set(docs.map((d) => d.doc.id));
    const stale = published
      .map((p) => p.id)
      .filter((id) => (id.startsWith(RECEIPT_DOC_PREFIX) || id.startsWith(RECALL_DOC_PREFIX)) && !wanted.has(id));
    if (stale.length > 0) await deleteDocuments(connection.connectionId, stale, result);

    // Receipts are immutable, so only send ones not yet published. Advisories are always refreshed.
    const publishedIds = new Set(published.map((p) => p.id));
    const toSend = docs.filter((d) => d.record.kind === 'recall' || !publishedIds.has(d.doc.id));
    await sendDocuments(connection.connectionId, toSend, result);
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : String(err));
    console.error(`[PartGate connector] syncAll: ${result.errors.at(-1)}`);
  }
  return result;
}

/** Status for the admin page. */
export async function getConnectorStatus() {
  const [connection, published, settings] = await Promise.all([getConnection(), listPublished(), getSettings()]);
  return {
    connected: Boolean(connection),
    connectionName: connection?.name ?? null,
    connectedAt: connection?.connectedAt ?? null,
    publishedReceipts: published.filter((p) => p.record.kind === 'receipt').length,
    publishedAdvisories: published.filter((p) => p.record.kind === 'recall').length,
    publishProjectKeys: settings.graphPublishProjectKeys ?? [],
    acknowledgedBy: settings.graphPublishAcknowledgedBy ?? null,
    acknowledgedAt: settings.graphPublishAcknowledgedAt ?? null,
  };
}

export { receiptDocumentId };
