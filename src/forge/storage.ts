import { signChainedReceipt } from '../core/signing';
import { getOrCreateSiteSigningKey } from './signingKey';
import { kvs } from '@forge/kvs';
import { claimContentChanged, stripApproval } from '../core/approval';
import { findLedgerEntry, normalizeCode, type GateContext } from '../core/gate';
import { appendToReceiptChain, GENESIS_HASH } from '../core/receipt';
import type { PartClaimDraft } from '../core/draft';
import type {
  AppSettings,
  BatchQuarantineRecord,
  ChainedReceipt,
  PartClaim,
  RecallTicketRecord,
  SerialLedgerEntry,
  SupplierRecord,
  VerificationReceipt,
} from '../core/types';

/*
 * Storage layout (v4)
 * -------------------
 * Every record lives under its own key and collections are read with prefix queries.
 * There are no shared index arrays, so concurrent writers cannot drop each other's entries.
 * Keys that must be unique (serial locks, chain slots) are written with keyPolicy FAIL_IF_EXISTS,
 * which makes the write itself the lock.
 *
 * Pre-v4 keys (whole-map suppliers/batches/ledger, index arrays, single-array chain) are still read
 * and merged so data from earlier installs keeps working.
 */

const SETTINGS_KEY = 'partgate:settings';
const LEGACY_SUPPLIERS_KEY = 'partgate:suppliers';
const LEGACY_LEDGER_KEY = 'partgate:ledger';
const LEGACY_BATCHES_KEY = 'partgate:batches';
const LEGACY_CHAIN_KEY = 'partgate:receipt-chain';
const CHAIN_HEAD_KEY = 'partgate:chain:head';

const SUPPLIER_PREFIX = 'partgate:supplier:';
const BATCH_PREFIX = 'partgate:batch:';
const SERIAL_PREFIX = 'partgate:serial:';
const CLAIM_PREFIX = 'partgate:claim:';
const CHAIN_ITEM_PREFIX = 'partgate:chain:item:';
const RECALL_TICKET_PREFIX = 'partgate:recall-ticket:';

const supplierKey = (id: string) => `${SUPPLIER_PREFIX}${normalizeCode(id)}`;
const batchKey = (code: string) => `${BATCH_PREFIX}${normalizeCode(code)}`;
const serialLockKey = (pn: string, sn: string) =>
  `${SERIAL_PREFIX}${normalizeCode(pn)}::${normalizeCode(sn)}`;
const chainItemKey = (seq: number) => `${CHAIN_ITEM_PREFIX}${seq}`;
const claimKey = (issueKey: string) => `${CLAIM_PREFIX}${normalizeCode(issueKey)}`;
const receiptKey = (issueKey: string) => `partgate:receipt:${normalizeCode(issueKey)}`;
const autoWarnKey = (issueKey: string) => `partgate:autowarn:${normalizeCode(issueKey)}`;
const witnessKey = (issueKey: string) => `partgate:witness:${normalizeCode(issueKey)}`;
const recallTicketKey = (issueKey: string) => `${RECALL_TICKET_PREFIX}${normalizeCode(issueKey)}`;

const MAX_CHAIN_APPEND_ATTEMPTS = 12;

interface ChainHeadMeta {
  length: number;
  headHash: string;
}

async function listByPrefix<T>(prefix: string): Promise<Array<{ key: string; value: T }>> {
  const out: Array<{ key: string; value: T }> = [];
  let cursor: string | undefined;
  do {
    let query = kvs
      .query()
      .where('key', { condition: 'BEGINS_WITH', values: [prefix] })
      .limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany<T>();
    for (const item of page.results) {
      out.push({ key: item.key, value: item.value });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

/**
 * Writes a key only if it does not exist yet. Returns false when another writer got there first.
 */
async function setIfAbsent<T>(key: string, value: T): Promise<boolean> {
  try {
    await kvs.set(key, value, { keyPolicy: 'FAIL_IF_EXISTS' });
    return true;
  } catch (err) {
    const existing = await kvs.get(key);
    if (existing !== undefined && existing !== null) return false;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function getSettings(): Promise<AppSettings> {
  return (await kvs.get<AppSettings>(SETTINGS_KEY)) ?? {};
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await kvs.set(SETTINGS_KEY, settings);
}

// ---------------------------------------------------------------------------
// Supplier directory and batch quarantine registry
// ---------------------------------------------------------------------------

export async function getSuppliers(): Promise<Record<string, SupplierRecord>> {
  const [legacy, items] = await Promise.all([
    kvs.get<Record<string, SupplierRecord>>(LEGACY_SUPPLIERS_KEY),
    listByPrefix<SupplierRecord>(SUPPLIER_PREFIX),
  ]);
  const merged: Record<string, SupplierRecord> = {};
  for (const rec of Object.values(legacy ?? {})) {
    merged[normalizeCode(rec.supplierId)] = rec;
  }
  for (const { value } of items) {
    merged[normalizeCode(value.supplierId)] = value;
  }
  return merged;
}

export async function upsertSupplier(record: SupplierRecord): Promise<SupplierRecord> {
  const normalized: SupplierRecord = { ...record, supplierId: normalizeCode(record.supplierId) };
  await kvs.set(supplierKey(normalized.supplierId), normalized);
  return normalized;
}

export async function upsertSuppliers(records: SupplierRecord[]): Promise<void> {
  await Promise.all(records.map((r) => upsertSupplier(r)));
}

export async function getQuarantinedBatches(): Promise<Record<string, BatchQuarantineRecord>> {
  const [legacy, items] = await Promise.all([
    kvs.get<Record<string, BatchQuarantineRecord>>(LEGACY_BATCHES_KEY),
    listByPrefix<BatchQuarantineRecord>(BATCH_PREFIX),
  ]);
  const merged: Record<string, BatchQuarantineRecord> = {};
  for (const rec of Object.values(legacy ?? {})) {
    merged[normalizeCode(rec.batchCode)] = rec;
  }
  for (const { value } of items) {
    merged[normalizeCode(value.batchCode)] = value;
  }
  return merged;
}

export async function setBatchQuarantine(record: BatchQuarantineRecord): Promise<void> {
  const code = normalizeCode(record.batchCode);
  await kvs.set(batchKey(code), { ...record, batchCode: code });
}

// ---------------------------------------------------------------------------
// Serial ledger (one key per part number + serial, written once)
// ---------------------------------------------------------------------------

export async function getSerialLedger(): Promise<Record<string, SerialLedgerEntry>> {
  const [legacy, items] = await Promise.all([
    kvs.get<Record<string, SerialLedgerEntry>>(LEGACY_LEDGER_KEY),
    listByPrefix<SerialLedgerEntry>(SERIAL_PREFIX),
  ]);

  const merged: Record<string, SerialLedgerEntry> = {};
  for (const entry of Object.values(legacy ?? {})) {
    if (entry?.serialNumber) merged[normalizeCode(entry.serialNumber)] = entry;
  }
  for (const { key, value } of items) {
    if (value?.serialNumber) merged[key.slice(SERIAL_PREFIX.length)] = value;
  }
  return merged;
}

export type SerialLockResult =
  | { locked: true; entry: SerialLedgerEntry }
  | { locked: false; existing: SerialLedgerEntry };

/**
 * Atomically binds a physical part (part number + serial) to one Jira issue.
 * Idempotent for the same issue; returns the conflicting entry when another issue already holds it.
 */
export async function lockSerialInLedger(entry: SerialLedgerEntry): Promise<SerialLockResult> {
  const normalized: SerialLedgerEntry = {
    ...entry,
    serialNumber: normalizeCode(entry.serialNumber),
    partNumber: normalizeCode(entry.partNumber),
    issueKey: normalizeCode(entry.issueKey),
    ...(entry.supplierId ? { supplierId: normalizeCode(entry.supplierId) } : {}),
    ...(entry.batchCode ? { batchCode: normalizeCode(entry.batchCode) } : {}),
  };

  // Entries written before v4 are keyed differently; honour them first.
  const [legacyMap, v3Entry] = await Promise.all([
    kvs.get<Record<string, SerialLedgerEntry>>(LEGACY_LEDGER_KEY),
    kvs.get<SerialLedgerEntry>(`${SERIAL_PREFIX}${normalized.serialNumber}`),
  ]);
  const legacy = findLedgerEntry(
    { ...(legacyMap ?? {}), ...(v3Entry ? { v3: v3Entry } : {}) },
    normalized.partNumber,
    normalized.serialNumber
  );
  if (legacy && normalizeCode(legacy.issueKey) !== normalized.issueKey) {
    return { locked: false, existing: legacy };
  }

  const key = serialLockKey(normalized.partNumber, normalized.serialNumber);
  if (await setIfAbsent(key, normalized)) {
    return { locked: true, entry: normalized };
  }

  const existing = await kvs.get<SerialLedgerEntry>(key);
  if (existing && normalizeCode(existing.issueKey) === normalized.issueKey) {
    await kvs.set(key, normalized);
    return { locked: true, entry: normalized };
  }
  return { locked: false, existing: existing as SerialLedgerEntry };
}

// ---------------------------------------------------------------------------
// Part claims
// ---------------------------------------------------------------------------

export async function getGateContext(): Promise<GateContext> {
  const [suppliers, serialLedger, quarantinedBatches] = await Promise.all([
    getSuppliers(),
    getSerialLedger(),
    getQuarantinedBatches(),
  ]);
  return { suppliers, serialLedger, quarantinedBatches };
}

export async function getPartClaim(issueKey: string): Promise<PartClaim | null> {
  return (await kvs.get<PartClaim>(claimKey(issueKey))) ?? null;
}

export interface SaveClaimOptions {
  /**
   * Only the human sign-off resolver and the demo seeder may write approval fields.
   * Every other writer has approval fields ignored: the existing approval is kept when the
   * claim content is unchanged and dropped when it changed.
   */
  allowApproval?: boolean;
}

export interface SaveClaimResult {
  claim: PartClaim;
  approvalCleared: boolean;
}

export async function savePartClaim(
  claim: PartClaim,
  options: SaveClaimOptions = {}
): Promise<SaveClaimResult> {
  const normalizedKey = normalizeCode(claim.issueKey);
  const incoming: PartClaim = { ...claim, issueKey: normalizedKey };

  let toSave: PartClaim;
  let approvalCleared = false;

  if (options.allowApproval) {
    toSave = incoming;
  } else {
    const existing = await getPartClaim(normalizedKey);
    const base = stripApproval(incoming);
    if (existing?.approverAccountId && !claimContentChanged(existing, incoming)) {
      toSave = {
        ...base,
        approverAccountId: existing.approverAccountId,
        approvedAt: existing.approvedAt,
        approvedClaimDigest: existing.approvedClaimDigest,
        approvalBasis: existing.approvalBasis,
      };
    } else {
      toSave = base;
      approvalCleared = Boolean(existing?.approverAccountId);
    }
  }

  await kvs.set(claimKey(normalizedKey), toSave);
  return { claim: toSave, approvalCleared };
}

export async function getAllPartClaims(): Promise<PartClaim[]> {
  const items = await listByPrefix<PartClaim>(CLAIM_PREFIX);
  return items.map((i) => i.value).filter((c): c is PartClaim => Boolean(c?.issueKey));
}

// ---------------------------------------------------------------------------
// AI-suggested drafts (separate from claims; never read by the gate)
// ---------------------------------------------------------------------------

const draftKey = (issueKey: string) => `partgate:draft:${normalizeCode(issueKey)}`;

export async function getDraft(issueKey: string): Promise<PartClaimDraft | null> {
  return (await kvs.get<PartClaimDraft>(draftKey(issueKey))) ?? null;
}

export async function saveDraft(draft: PartClaimDraft): Promise<void> {
  await kvs.set(draftKey(draft.issueKey), { ...draft, issueKey: normalizeCode(draft.issueKey) });
}

export async function deleteDraft(issueKey: string): Promise<void> {
  await kvs.delete(draftKey(issueKey));
}

// ---------------------------------------------------------------------------
// Receipts and the append-only hash chain
// ---------------------------------------------------------------------------

export async function getStoredReceipt(
  issueKey: string
): Promise<ChainedReceipt | VerificationReceipt | null> {
  return (await kvs.get<ChainedReceipt | VerificationReceipt>(receiptKey(issueKey))) ?? null;
}

export async function saveStoredReceipt(
  issueKey: string,
  receipt: ChainedReceipt | VerificationReceipt
): Promise<void> {
  await kvs.set(receiptKey(issueKey), receipt);
}

export async function getReceiptChain(): Promise<ChainedReceipt[]> {
  const items = await listByPrefix<ChainedReceipt>(CHAIN_ITEM_PREFIX);
  if (items.length > 0) {
    return items
      .map((i) => i.value)
      .filter((r): r is ChainedReceipt => Boolean(r))
      .sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  }
  return (await kvs.get<ChainedReceipt[]>(LEGACY_CHAIN_KEY)) ?? [];
}

async function migrateLegacyChainIfNeeded(): Promise<void> {
  const items = await listByPrefix<ChainedReceipt>(CHAIN_ITEM_PREFIX);
  if (items.length > 0) return;
  const legacy = (await kvs.get<ChainedReceipt[]>(LEGACY_CHAIN_KEY)) ?? [];
  for (const entry of legacy) {
    await setIfAbsent(chainItemKey(entry.sequenceNumber), entry);
  }
}

/**
 * Appends a receipt to the hash chain. Each sequence slot is claimed with FAIL_IF_EXISTS, so two
 * concurrent closes can never write the same slot; the loser re-reads the chain and retries.
 */
export async function appendChainedReceipt(
  receipt: VerificationReceipt
): Promise<ChainedReceipt> {
  await migrateLegacyChainIfNeeded();

  for (let attempt = 0; attempt < MAX_CHAIN_APPEND_ATTEMPTS; attempt++) {
    const existingChain = await getReceiptChain();
    const { chain, entry, appended } = appendToReceiptChain(existingChain, receipt);
    if (appended) {
      const signingKey = await getOrCreateSiteSigningKey();
      entry.signature = signChainedReceipt(entry, signingKey.privateKeyPem, signingKey.keyId);
    }

    if (!appended || (await setIfAbsent(chainItemKey(entry.sequenceNumber), entry))) {
      const head: ChainHeadMeta = {
        length: chain.length,
        headHash: chain.length > 0 ? chain[chain.length - 1].chainHash : GENESIS_HASH,
      };
      await Promise.all([
        kvs.set(CHAIN_HEAD_KEY, head),
        saveStoredReceipt(receipt.payload.issueKey, entry),
      ]);
      return entry;
    }

    // Lost the slot to a concurrent close. Back off with jitter so retries do not stay in lockstep.
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 40 * (attempt + 1)));
  }

  throw new Error(
    `PartGate could not append to the receipt chain after ${MAX_CHAIN_APPEND_ATTEMPTS} attempts (high contention).`
  );
}

// ---------------------------------------------------------------------------
// Recall remediation tickets (exempt from the claim requirement)
// ---------------------------------------------------------------------------

export async function markRecallTicket(record: RecallTicketRecord): Promise<void> {
  await kvs.set(recallTicketKey(record.issueKey), {
    ...record,
    issueKey: normalizeCode(record.issueKey),
  });
}

export async function getRecallTicket(issueKey: string): Promise<RecallTicketRecord | null> {
  return (await kvs.get<RecallTicketRecord>(recallTicketKey(issueKey))) ?? null;
}

export async function getRecallTicketKeys(): Promise<Set<string>> {
  const items = await listByPrefix<RecallTicketRecord>(RECALL_TICKET_PREFIX);
  return new Set(items.map((i) => i.key.slice(RECALL_TICKET_PREFIX.length)));
}

// ---------------------------------------------------------------------------
// Idempotency markers for comments
// ---------------------------------------------------------------------------

export async function getLastAutoWarnHash(issueKey: string): Promise<string | null> {
  return (await kvs.get<string>(autoWarnKey(issueKey))) ?? null;
}

export async function saveLastAutoWarnHash(issueKey: string, hash: string): Promise<void> {
  await kvs.set(autoWarnKey(issueKey), hash);
}

export async function getWitnessCommentHash(issueKey: string): Promise<string | null> {
  return (await kvs.get<string>(witnessKey(issueKey))) ?? null;
}

const goalNotifyKey = (issueKey: string) => `partgate:goal-notify:${normalizeCode(issueKey)}`;

export async function getGoalNotifyMarker(issueKey: string): Promise<string | null> {
  return (await kvs.get<string>(goalNotifyKey(issueKey))) ?? null;
}

export async function saveGoalNotifyMarker(issueKey: string, marker: string): Promise<void> {
  await kvs.set(goalNotifyKey(issueKey), marker);
}

export async function saveWitnessCommentHash(issueKey: string, hash: string): Promise<void> {
  await kvs.set(witnessKey(issueKey), hash);
}
