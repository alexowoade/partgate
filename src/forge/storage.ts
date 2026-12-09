import { kvs } from '@forge/kvs';
import { normalizeCode, type GateContext } from '../core/gate';
import type {
  PartClaim,
  SerialLedgerEntry,
  SupplierRecord,
  VerificationReceipt,
} from '../core/types';

const SUPPLIERS_KEY = 'partgate:suppliers';
const LEDGER_KEY = 'partgate:ledger';
const claimKey = (issueKey: string) => `partgate:claim:${normalizeCode(issueKey)}`;
const receiptKey = (issueKey: string) => `partgate:receipt:${normalizeCode(issueKey)}`;

export async function getSuppliers(): Promise<Record<string, SupplierRecord>> {
  return (await kvs.get<Record<string, SupplierRecord>>(SUPPLIERS_KEY)) ?? {};
}

export async function saveSuppliers(suppliers: Record<string, SupplierRecord>): Promise<void> {
  await kvs.set(SUPPLIERS_KEY, suppliers);
}

export async function getSerialLedger(): Promise<Record<string, SerialLedgerEntry>> {
  return (await kvs.get<Record<string, SerialLedgerEntry>>(LEDGER_KEY)) ?? {};
}

export async function recordSerialInLedger(entry: SerialLedgerEntry): Promise<void> {
  const ledger = await getSerialLedger();
  ledger[normalizeCode(entry.serialNumber)] = entry;
  await kvs.set(LEDGER_KEY, ledger);
}

export async function getGateContext(): Promise<GateContext> {
  const [suppliers, serialLedger] = await Promise.all([
    getSuppliers(),
    getSerialLedger(),
  ]);
  return { suppliers, serialLedger };
}

export async function getPartClaim(issueKey: string): Promise<PartClaim | null> {
  return (await kvs.get<PartClaim>(claimKey(issueKey))) ?? null;
}

export async function savePartClaim(claim: PartClaim): Promise<void> {
  await kvs.set(claimKey(claim.issueKey), claim);
}

export async function getStoredReceipt(issueKey: string): Promise<VerificationReceipt | null> {
  return (await kvs.get<VerificationReceipt>(receiptKey(issueKey))) ?? null;
}

export async function saveStoredReceipt(
  issueKey: string,
  receipt: VerificationReceipt
): Promise<void> {
  await kvs.set(receiptKey(issueKey), receipt);
}
