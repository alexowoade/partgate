import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  Heading,
  Label,
  SectionMessage,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const FleetCommandApp = () => {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [targetType, setTargetType] = useState<'BATCH' | 'SUPPLIER'>('BATCH');
  const [targetValue, setTargetValue] = useState('BATCH-2026-Q4');
  const [reason, setReason] = useState('Emergency recall directive — suspect seal batch');
  const [blastResult, setBlastResult] = useState<any>(null);
  const [spawnResult, setSpawnResult] = useState<any>(null);
  const [tamperResult, setTamperResult] = useState<any>(null);
  const [auditPack, setAuditPack] = useState<any>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadDashboard = async () => {
    setLoading(true);
    const res: any = await invoke('getFleetDashboard');
    setData(res);
    setLoading(false);
  };

  useEffect(() => {
    loadDashboard();
  }, []);

  const onRunRecall = async (enforceQuarantine: boolean) => {
    setBusy(true);
    setStatusMsg(null);
    setSpawnResult(null);
    const res: any = await invoke('runRecallAnalysis', {
      targetType,
      targetValue,
      reason,
      enforceQuarantine,
    });
    if (res?.error) {
      setStatusMsg(res.error);
    } else {
      setBlastResult(res);
      setStatusMsg(
        enforceQuarantine
          ? `Quarantine enforced for ${targetType} ${targetValue} and blast radius calculated.`
          : `Dry-run blast radius calculated for ${targetType} ${targetValue}.`
      );
      await loadDashboard();
    }
    setBusy(false);
  };

  const onClearBatch = async (batchCode: string) => {
    setBusy(true);
    await invoke('clearBatchQuarantine', { batchCode });
    setStatusMsg(`Cleared quarantine on batch ${batchCode}.`);
    await loadDashboard();
    setBusy(false);
  };

  const onSpawnTickets = async () => {
    setBusy(true);
    const res: any = await invoke('spawnRecallTickets', {
      projectKey: data?.projectKey ?? 'REP',
      targetType,
      targetValue,
      reason,
    });
    setSpawnResult(res);
    setBusy(false);
  };

  const onSimulateTamper = async () => {
    setBusy(true);
    const res: any = await invoke('simulateTamperTest');
    setTamperResult(res);
    setBusy(false);
  };

  const onExportPack = async () => {
    setBusy(true);
    const res: any = await invoke('exportAuditPack');
    setAuditPack(res);
    setBusy(false);
  };

  if (loading || !data) {
    return <Text>Loading PartGate Fleet Command...</Text>;
  }

  const chainOk = data.chainVerification?.valid === true;
  const kpiAppearance = chainOk ? 'success' : 'error';
  const batchBtnAppearance = targetType === 'BATCH' ? 'primary' : 'default';
  const supplierBtnAppearance = targetType === 'SUPPLIER' ? 'primary' : 'default';

  const blast = blastResult?.blastRadius;
  const blastTitle = blast
    ? `Blast Radius: ${blast.target.type} ${blast.target.value}`
    : 'Blast Radius';
  const blastAppearance = blast && blast.totalImpacted > 0 ? 'warning' : 'information';
  const spawnAppearance = spawnResult?.errors?.length > 0 ? 'warning' : 'success';
  const tamperAppearance =
    tamperResult?.before?.valid && !tamperResult?.after?.valid ? 'success' : 'warning';

  const selectBatchTarget = () => {
    setTargetType('BATCH');
    setTargetValue('BATCH-2026-Q4');
  };

  const selectSupplierTarget = () => {
    setTargetType('SUPPLIER');
    setTargetValue('SUP-OEM-01');
  };

  const handleTargetValueChange = (e: any) => setTargetValue(e?.target?.value ?? '');
  const handleReasonChange = (e: any) => setReason(e?.target?.value ?? '');
  const handlePreviewRecall = () => onRunRecall(false);
  const handleEnforceRecall = () => onRunRecall(true);

  return (
    <Stack space="space.300">
      <Box>
        <Heading as="h2">PartGate Fleet Command — Project {data.projectKey}</Heading>
        <Text>
          Closed-loop repair compliance, recall blast-radius quarantine, and cryptographic receipt
          chain verification (100% Runs on Atlassian).
        </Text>
      </Box>

      {statusMsg && (
        <SectionMessage appearance="information" title="Fleet Update">
          <Text>{statusMsg}</Text>
        </SectionMessage>
      )}

      <SectionMessage
        appearance={kpiAppearance}
        title="Live Compliance KPIs & Hash Chain Integrity"
      >
        <Stack space="space.100">
          <Text>
            Tracked Repairs: {data.kpis.totalTrackedRepairs} | Verified Serials in Ledger:{' '}
            {data.kpis.verifiedLedgerCount} | Active Blocked Repairs: {data.kpis.activeBlockedCount}
          </Text>
          <Text>
            Flagged Suppliers: {data.kpis.quarantinedSuppliersCount} | Quarantined Batches:{' '}
            {data.kpis.quarantinedBatchesCount}
          </Text>
          <Text>
            Receipt Hash Chain: {chainOk ? 'VALID' : 'BROKEN'} ({data.chainVerification.length}{' '}
            chained receipts) | Head: {data.chainVerification.headChainHash}
          </Text>
          <Box>
            <Button appearance="subtle" isDisabled={busy} onClick={loadDashboard}>
              Refresh Fleet Telemetry
            </Button>
          </Box>
        </Stack>
      </SectionMessage>

      <Stack space="space.150">
        <Heading as="h3">1. Batch & Supplier Recall Blast-Radius Engine</Heading>
        <Box>
          <Button
            appearance={batchBtnAppearance}
            onClick={selectBatchTarget}
            isDisabled={busy}
          >
            Target: BATCH
          </Button>{' '}
          <Button
            appearance={supplierBtnAppearance}
            onClick={selectSupplierTarget}
            isDisabled={busy}
          >
            Target: SUPPLIER
          </Button>
        </Box>

        <Label labelFor="fc-target-value">
          {targetType === 'BATCH'
            ? 'Batch Code (e.g., BATCH-2026-Q4)'
            : 'Supplier ID (e.g., SUP-OEM-01)'}
        </Label>
        <Textfield
          id="fc-target-value"
          value={targetValue}
          onChange={handleTargetValueChange}
        />

        <Label labelFor="fc-reason">Recall Directive / Reason</Label>
        <Textfield
          id="fc-reason"
          value={reason}
          onChange={handleReasonChange}
        />

        <Box>
          <Button appearance="default" onClick={handlePreviewRecall} isDisabled={busy}>
            Preview Blast Radius
          </Button>{' '}
          <Button appearance="danger" onClick={handleEnforceRecall} isDisabled={busy}>
            Quarantine & Block Fleet
          </Button>
        </Box>
      </Stack>

      {blast && (
        <SectionMessage appearance={blastAppearance} title={blastTitle}>
          <Stack space="space.100">
            <Text>
              Total Impacted: {blast.totalImpacted} | Closed Field Recalls:{' '}
              {blast.closedFieldRecallsCount} | Open Blocked Repairs:{' '}
              {blast.openBlockedRepairsCount}
            </Text>
            {blast.impactedItems.map((item: any) => (
              <Text key={item.issueKey}>
                [{item.severity}] {item.issueKey} — {item.partNumber} / {item.serialNumber} /{' '}
                {item.supplierId} / {item.batchCode} ({item.state})
              </Text>
            ))}
            {blast.totalImpacted > 0 && (
              <Box>
                <Button appearance="primary" isDisabled={busy} onClick={onSpawnTickets}>
                  Auto-Spawn Jira Recall Tickets
                </Button>
              </Box>
            )}
          </Stack>
        </SectionMessage>
      )}

      {spawnResult && (
        <SectionMessage
          appearance={spawnAppearance}
          title="Recall Remediation Tickets Created"
        >
          <Stack space="space.100">
            <Text>
              Created:{' '}
              {spawnResult.createdKeys?.length > 0 ? spawnResult.createdKeys.join(', ') : 'None'}
            </Text>
            {spawnResult.errors?.length > 0 && (
              <Text>Errors: {spawnResult.errors.join(' | ')}</Text>
            )}
          </Stack>
        </SectionMessage>
      )}

      {data.batches?.length > 0 && (
        <Stack space="space.100">
          <Heading as="h3">Active Batch Quarantine Registry</Heading>
          {data.batches.map((b: any) => (
            <Box key={b.batchCode}>
              <Text>
                {b.batchCode} — [{b.status}] {b.reason}
              </Text>
              {b.status === 'QUARANTINED' && (
                <Button
                  appearance="subtle"
                  onClick={() => onClearBatch(b.batchCode)}
                  isDisabled={busy}
                >
                  Clear Quarantine ({b.batchCode})
                </Button>
              )}
            </Box>
          ))}
        </Stack>
      )}

      <Stack space="space.150">
        <Heading as="h3">2. Tamper-Evident Ledger Verification & Auditor Export</Heading>
        <Box>
          <Button appearance="default" isDisabled={busy} onClick={onSimulateTamper}>
            Run Live Tamper-Detection Test
          </Button>{' '}
          <Button appearance="primary" isDisabled={busy} onClick={onExportPack}>
            Generate Offline Audit Evidence Pack (JSON)
          </Button>
        </Box>

        {tamperResult && (
          <SectionMessage
            appearance={tamperAppearance}
            title="Cryptographic Tamper-Detection Proof"
          >
            <Stack space="space.100">
              <Text>
                Mode:{' '}
                {tamperResult.usedSyntheticSample
                  ? 'In-Memory Sample Chain (2 links)'
                  : 'Live Production Chain'}
              </Text>
              <Text>Mutation Tested: {tamperResult.mutationDescription}</Text>
              <Text>
                Before Tamper: {tamperResult.before.valid ? 'VALID' : 'INVALID'} (Head:{' '}
                {tamperResult.before.headChainHash})
              </Text>
              <Text>
                After Tamper: {tamperResult.after.valid ? 'VALID' : 'TAMPER DETECTED'} (Broken at
                Sequence #{tamperResult.after.brokenAtSequence})
              </Text>
              {tamperResult.after.errors?.map((e: string, idx: number) => (
                <Text key={String(idx)}>{e}</Text>
              ))}
            </Stack>
          </SectionMessage>
        )}

        {auditPack && (
          <SectionMessage
            appearance="information"
            title="Offline-Verifiable Audit Evidence Pack"
          >
            <Stack space="space.100">
              <Text>
                Receipts: {auditPack.receiptsCount} | Chain Status:{' '}
                {auditPack.valid ? 'VALID' : 'BROKEN'} | Verify offline with: node
                scripts/verify-pack.mjs audit-pack.json
              </Text>
              <Text>{auditPack.json}</Text>
            </Stack>
          </SectionMessage>
        )}
      </Stack>

      <Stack space="space.100">
        <Heading as="h3">3. Fleet Repair Register ({data.repairs.length})</Heading>
        {data.repairs.length === 0 && (
          <Text>No repairs indexed yet. Seed demo data or save a claim on any repair ticket.</Text>
        )}
        {data.repairs.map((r: any) => {
          const badgeAppearance = r.allowed ? 'added' : 'removed';
          return (
            <Box key={r.issueKey}>
              <Badge appearance={badgeAppearance}>
                {r.allowed ? 'PASS' : 'BLOCKED'}
              </Badge>{' '}
              <Text>
                {r.issueKey} — {r.partNumber} | {r.serialNumber} | {r.supplierId} | Batch:{' '}
                {r.batchCode}
                {r.lotExpiryDate ? ` | Exp: ${r.lotExpiryDate}` : ''}
                {!r.allowed ? ` | Blockers: ${r.failureCodes.join(', ')}` : ''}
              </Text>
            </Box>
          );
        })}
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <FleetCommandApp />
  </React.StrictMode>
);
