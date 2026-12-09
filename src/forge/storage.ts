import { kvs } from '@forge/kvs';
import { normalizeCode, type GateContext } from '../core/gate';
import { appendToReceiptChain } from '../core/receipt';
import type {
  BatchQuarantineRecord,
  ChainedReceipt,
  PartClaim,
  SerialLedgerEntry,
  SupplierRecord,
  VerificationReceipt,
} from '../core/types';

const SUPPLIERS_KEY = 'partgate:suppliers';
const LEDGER_KEY = 'partgate:ledger';
const BATCHES_KEY = 'partgate:batches';
const CLAIM_INDEX_KEY = 'partgate:claim-index';
const RECEIPT_CHAIN_KEY = 'partgate:receipt-chain';

const claimKey = (issueKey: string) => `partgate:claim:${normalizeCode(issueKey)}`;
const receiptKey = (issueKey: string) => `partgate:receipt:${normalizeCode(issueKey)}`;
const autoWarnKey = (issueKey: string) => `partgate:autowarn:${normalizeCode(issueKey)}`;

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
  return (await kvs.get<Record<string, SerialLedgerEntry>>(LEDGER_KEY)) ?? {};
}

export async function recordSerialInLedger(entry: SerialLedgerEntry): Promise<void> {
  const ledger = await getSerialLedger();
  ledger[normalizeCode(entry.serialNumber)] = {
    ...entry,
    serialNumber: normalizeCode(entry.serialNumber),
    partNumber: normalizeCode(entry.partNumber),
    issueKey: normalizeCode(entry.issueKey),
    ...(entry.supplierId ? { supplierId: normalizeCode(entry.supplierId) } : {}),
    ...(entry.batchCode ? { batchCode: normalizeCode(entry.batchCode) } : {}),
  };
  await kvs.set(LEDGER_KEY, ledger);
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

async function indexIssueKey(issueKey: string): Promise<void> {
  const normalized = normalizeCode(issueKey);
  const existing = await getTrackedIssueKeys();
  if (!existing.includes(normalized)) {
    await kvs.set(CLAIM_INDEX_KEY, [...existing, normalized]);
  }
}

export async function getPartClaim(issueKey: string): Promise<PartClaim | null> {
  return (await kvs.get<PartClaim>(claimKey(issueKey))) ?? null;
}

export async function savePartClaim(claim: PartClaim): Promise<void> {
  const normalizedKey = normalizeCode(claim.issueKey);
  await Promise.all([
    kvs.set(claimKey(normalizedKey), { ...claim, issueKey: normalizedKey }),
    indexIssueKey(normalizedKey),
  ]);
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
  return (await kvs.get<ChainedReceipt[]>(RECEIPT_CHAIN_KEY)) ?? [];
}

export async function saveReceiptChain(chain: ChainedReceipt[]): Promise<void> {
  await kvs.set(RECEIPT_CHAIN_KEY, chain);
}

export async function appendChainedReceipt(
  receipt: VerificationReceipt
): Promise<ChainedReceipt> {
  const existingChain = await getReceiptChain();
  const { chain, entry, appended } = appendToReceiptChain(existingChain, receipt);
  if (appended) {
    await saveReceiptChain(chain);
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
