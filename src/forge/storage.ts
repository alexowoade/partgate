import { kvs } from '@forge/kvs';
import { normalizeCode, type GateContext } from '../core/gate';
import { appendToReceiptChain, GENESIS_HASH } from '../core/receipt';
import type {
  BatchQuarantineRecord,
  ChainedReceipt,
  PartClaim,
  SerialLedgerEntry,
  SupplierRecord,
  VerificationReceipt,
} from '../core/types';

const SUPPLIERS_KEY = 'partgate:suppliers';
const LEGACY_LEDGER_KEY = 'partgate:ledger';
const SERIAL_INDEX_KEY = 'partgate:serial-index';
const BATCHES_KEY = 'partgate:batches';
const CLAIM_INDEX_KEY = 'partgate:claim-index';
const LEGACY_CHAIN_KEY = 'partgate:receipt-chain';
const CHAIN_HEAD_KEY = 'partgate:chain:head';

const serialItemKey = (sn: string) => `partgate:serial:${normalizeCode(sn)}`;
const chainItemKey = (seq: number) => `partgate:chain:item:${seq}`;
const claimKey = (issueKey: string) => `partgate:claim:${normalizeCode(issueKey)}`;
const receiptKey = (issueKey: string) => `partgate:receipt:${normalizeCode(issueKey)}`;
const autoWarnKey = (issueKey: string) => `partgate:autowarn:${normalizeCode(issueKey)}`;
const witnessKey = (issueKey: string) => `partgate:witness:${normalizeCode(issueKey)}`;

interface ChainHeadMeta {
  length: number;
  headHash: string;
}

export async function getSuppliers(): Promise<Record<string, SupplierRecord>> {
  return (await kvs.get<Record<string, SupplierRecord>>(SUPPLIERS_KEY)) ?? {};
}

export async function saveSuppliers(suppliers: Record<string, SupplierRecord>): Promise<void> {
  await kvs.set(SUPPLIERS_KEY, suppliers);
}

export async function getQuarantinedBatches(): Promise<Record<string, BatchQuarantineRecord>> {
  return (await kvs.get<Record<string, BatchQuarantineRecord>>(BATCHES_KEY)) ?? {};
}

export async function saveQuarantinedBatches(
  batches: Record<string, BatchQuarantineRecord>
): Promise<void> {
  await kvs.set(BATCHES_KEY, batches);
}

export async function setBatchQuarantine(
  record: BatchQuarantineRecord
): Promise<Record<string, BatchQuarantineRecord>> {
  const batches = await getQuarantinedBatches();
  const key = normalizeCode(record.batchCode);
  batches[key] = { ...record, batchCode: key };
  await saveQuarantinedBatches(batches);
  return batches;
}

export async function getSerialLedger(): Promise<Record<string, SerialLedgerEntry>> {
  const [legacy, index] = await Promise.all([
    kvs.get<Record<string, SerialLedgerEntry>>(LEGACY_LEDGER_KEY),
    kvs.get<string[]>(SERIAL_INDEX_KEY),
  ]);

  const merged: Record<string, SerialLedgerEntry> = { ...(legacy ?? {}) };
  const keys = index ?? [];
  if (keys.length > 0) {
    const entries = await Promise.all(
      keys.map((sn) => kvs.get<SerialLedgerEntry>(serialItemKey(sn)))
    );
    for (const entry of entries) {
      if (entry?.serialNumber) {
        merged[normalizeCode(entry.serialNumber)] = entry;
      }
    }
  }
  return merged;
}

export async function recordSerialInLedger(entry: SerialLedgerEntry): Promise<void> {
  const sn = normalizeCode(entry.serialNumber);
  const normalizedEntry: SerialLedgerEntry = {
    ...entry,
    serialNumber: sn,
    partNumber: normalizeCode(entry.partNumber),
    issueKey: normalizeCode(entry.issueKey),
    ...(entry.supplierId ? { supplierId: normalizeCode(entry.supplierId) } : {}),
    ...(entry.batchCode ? { batchCode: normalizeCode(entry.batchCode) } : {}),
  };

  const existingIndex = (await kvs.get<string[]>(SERIAL_INDEX_KEY)) ?? [];
  const nextIndex = existingIndex.includes(sn) ? existingIndex : [...existingIndex, sn];

  await Promise.all([
    kvs.set(serialItemKey(sn), normalizedEntry),
    kvs.set(SERIAL_INDEX_KEY, nextIndex),
  ]);
}

export async function getGateContext(): Promise<GateContext> {
  const [suppliers, serialLedger, quarantinedBatches] = await Promise.all([
    getSuppliers(),
    getSerialLedger(),
    getQuarantinedBatches(),
  ]);
  return { suppliers, serialLedger, quarantinedBatches };
}

export async function getTrackedIssueKeys(): Promise<string[]> {
  return (await kvs.get<string[]>(CLAIM_INDEX_KEY)) ?? [];
}

async function indexIssueKeys(issueKeys: string[]): Promise<void> {
  const existing = await getTrackedIssueKeys();
  const merged = new Set(existing.map(normalizeCode));
  let changed = false;

  for (const key of issueKeys) {
    const normalized = normalizeCode(key);
    if (normalized && !merged.has(normalized)) {
      merged.add(normalized);
      changed = true;
    }
  }

  if (changed) {
    await kvs.set(CLAIM_INDEX_KEY, Array.from(merged));
  }
}

export async function getPartClaim(issueKey: string): Promise<PartClaim | null> {
  return (await kvs.get<PartClaim>(claimKey(issueKey))) ?? null;
}

export async function savePartClaim(claim: PartClaim): Promise<void> {
  const normalizedKey = normalizeCode(claim.issueKey);
  await kvs.set(claimKey(normalizedKey), { ...claim, issueKey: normalizedKey });
  await indexIssueKeys([normalizedKey]);
}

export async function savePartClaimsBatch(claims: PartClaim[]): Promise<void> {
  const normalized = claims.map((c) => ({ ...c, issueKey: normalizeCode(c.issueKey) }));
  await Promise.all(normalized.map((c) => kvs.set(claimKey(c.issueKey), c)));
  await indexIssueKeys(normalized.map((c) => c.issueKey));
}

export async function getAllPartClaims(): Promise<PartClaim[]> {
  const keys = await getTrackedIssueKeys();
  const claims = await Promise.all(keys.map((k) => getPartClaim(k)));
  return claims.filter((c): c is PartClaim => c !== null);
}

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
  const head = await kvs.get<ChainHeadMeta>(CHAIN_HEAD_KEY);
  if (head && head.length > 0) {
    const seqs = Array.from({ length: head.length }, (_, idx) => idx + 1);
    const items = await Promise.all(
      seqs.map((seq) => kvs.get<ChainedReceipt>(chainItemKey(seq)))
    );
    return items.filter((item): item is ChainedReceipt => Boolean(item));
  }
  return (await kvs.get<ChainedReceipt[]>(LEGACY_CHAIN_KEY)) ?? [];
}

export async function saveReceiptChain(chain: ChainedReceipt[]): Promise<void> {
  const head: ChainHeadMeta = {
    length: chain.length,
    headHash: chain.length > 0 ? chain[chain.length - 1].chainHash : GENESIS_HASH,
  };
  await Promise.all([
    ...chain.map((entry) => kvs.set(chainItemKey(entry.sequenceNumber), entry)),
    kvs.set(CHAIN_HEAD_KEY, head),
  ]);
}

export async function appendChainedReceipt(
  receipt: VerificationReceipt
): Promise<ChainedReceipt> {
  const existingChain = await getReceiptChain();
  const { chain, entry, appended } = appendToReceiptChain(existingChain, receipt);

  if (appended) {
    const head = await kvs.get<ChainHeadMeta>(CHAIN_HEAD_KEY);
    if (!head && existingChain.length > 0) {
      await saveReceiptChain(chain);
    } else {
      await Promise.all([
        kvs.set(chainItemKey(entry.sequenceNumber), entry),
        kvs.set(CHAIN_HEAD_KEY, {
          length: chain.length,
          headHash: entry.chainHash,
        } as ChainHeadMeta),
      ]);
    }
  }

  await saveStoredReceipt(receipt.payload.issueKey, entry);
  return entry;
}

export async function getLastAutoWarnHash(issueKey: string): Promise<string | null> {
  return (await kvs.get<string>(autoWarnKey(issueKey))) ?? null;
}

export async function saveLastAutoWarnHash(issueKey: string, hash: string): Promise<void> {
  await kvs.set(autoWarnKey(issueKey), hash);
}

export async function getWitnessCommentHash(issueKey: string): Promise<string | null> {
  return (await kvs.get<string>(witnessKey(issueKey))) ?? null;
}

export async function saveWitnessCommentHash(issueKey: string, hash: string): Promise<void> {
  await kvs.set(witnessKey(issueKey), hash);
}
