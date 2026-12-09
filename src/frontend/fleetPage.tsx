import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Lozenge,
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
  const [reason, setReason] = useState('FAA/OEM Airworthiness Directive — suspected seal defect');
  const [blastResult, setBlastResult] = useState<any>(null);
  const [spawnResult, setSpawnResult] = useState<any>(null);
  const [broadcastResult, setBroadcastResult] = useState<any>(null);
  const [tamperResult, setTamperResult] = useState<any>(null);
  const [auditPack, setAuditPack] = useState<any>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const loadDashboard = async (hydrateActiveBlast = true) => {
    setLoading(true);
    const res: any = await invoke('getFleetDashboard');
    setData(res);
    if (hydrateActiveBlast && res?.activeBlastRadius) {
      setBlastResult({ enforced: true, blastRadius: res.activeBlastRadius });
      setTargetType(res.activeBlastRadius.target.type);
      setTargetValue(res.activeBlastRadius.target.value);
      setReason(res.activeBlastRadius.target.reason);
    }
    setLoading(false);
  };

  useEffect(() => {
    loadDashboard(true);
  }, []);

  const onSeedDemo = async () => {
    setBusy(true);
    setStatusMsg(null);
    setBlastResult(null);
    setSpawnResult(null);
    setBroadcastResult(null);
    const res: any = await invoke('seedDemoData');
    setStatusMsg(
      `Loaded Aviation MRO Demo Scenario for ${res.projectKey}: ${res.suppliersSeeded} suppliers, ${res.repairsSeeded.join(', ')}, Receipt #1 minted for ${res.receiptMintedFor}.`
    );
    await loadDashboard(false);
    setBusy(false);
  };

  const onRunRecall = async (
    enforceQuarantine: boolean,
    override?: { type: 'BATCH' | 'SUPPLIER'; value: string; reason: string }
  ) => {
    const activeType = override?.type ?? targetType;
    const activeValue = override?.value ?? targetValue;
    const activeReason = override?.reason ?? reason;

    if (override) {
      setTargetType(activeType);
      setTargetValue(activeValue);
      setReason(activeReason);
    }

    setBusy(true);
    setStatusMsg(null);
    setSpawnResult(null);
    setBroadcastResult(null);
    const res: any = await invoke('runRecallAnalysis', {
      targetType: activeType,
      targetValue: activeValue,
      reason: activeReason,
      enforceQuarantine,
    });
    if (res?.error) {
      setStatusMsg(res.error);
    } else {
      setBlastResult(res);
      setStatusMsg(
        enforceQuarantine
          ? `Quarantine enforced for ${activeType} ${activeValue} — ${res.blastRadius.totalImpacted} repair(s) impacted.`
          : `Blast radius computed for ${activeType} ${activeValue} — ${res.blastRadius.totalImpacted} repair(s) impacted.`
      );
      await loadDashboard(false);
    }
    setBusy(false);
  };

  const onClearBatch = async (batchCode: string) => {
    setBusy(true);
    await invoke('clearBatchQuarantine', { batchCode });
    setBlastResult(null);
    setStatusMsg(`Cleared quarantine on batch ${batchCode}.`);
    await loadDashboard(false);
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

  const onBroadcastNotice = async () => {
    setBusy(true);
    const res: any = await invoke('broadcastRecallNotice', {
      targetType,
      targetValue,
      reason,
    });
    setBroadcastResult(res);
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
  const isFreshSite = data.kpis.totalTrackedRepairs === 0 && data.suppliers.length === 0;

  const blast = blastResult?.blastRadius;
  const blastTitle = blast
    ? `Blast Radius: ${blast.target.type} ${blast.target.value}`
    : 'Blast Radius';
  const blastAppearance = blast && blast.totalImpacted > 0 ? 'warning' : 'information';
  const spawnAppearance = spawnResult?.errors?.length > 0 ? 'warning' : 'success';
  const broadcastAppearance = broadcastResult?.errors?.length > 0 ? 'warning' : 'success';
  const tamperAppearance =
    tamperResult?.before?.valid && !tamperResult?.after?.valid ? 'success' : 'warning';

  const selectBatchTarget = () => {
    setTargetType('BATCH');
    setTargetValue('BATCH-2026-Q4');
  };

  const selectSupplierTarget = () => {
    setTargetType('SUPPLIER');
    setTargetValue('SUP-BAD-99');
  };

  const handleTargetValueChange = (e: any) => setTargetValue(e?.target?.value ?? '');
  const handleReasonChange = (e: any) => setReason(e?.target?.value ?? '');
  const handlePreviewRecall = () => onRunRecall(false);
  const handleEnforceRecall = () => onRunRecall(true);
  const handleRefresh = () => loadDashboard(true);

  const blastHead = {
    cells: [
      { key: 'issue', content: 'Issue' },
      { key: 'severity', content: 'Severity' },
      { key: 'part', content: 'Part / Serial' },
      { key: 'supplier', content: 'Supplier / Batch' },
      { key: 'state', content: 'State' },
    ],
  };

  const blastRows = (blast?.impactedItems ?? []).map((item: any) => {
    const sevAppearance =
      item.severity === 'CRITICAL_FIELD_RECALL' ? 'removed' : 'moved';
    return {
      key: item.issueKey,
      cells: [
        { key: 'issue', content: item.issueKey },
        {
          key: 'severity',
          content: (
            <Lozenge appearance={sevAppearance} isBold>
              {item.severity}
            </Lozenge>
          ),
        },
        { key: 'part', content: `${item.partNumber} / ${item.serialNumber}` },
        { key: 'supplier', content: `${item.supplierId} / ${item.batchCode}` },
        { key: 'state', content: item.state },
      ],
    };
  });

  const repairsHead = {
    cells: [
      { key: 'status', content: 'Gate' },
      { key: 'issue', content: 'Issue' },
      { key: 'part', content: 'Part / Serial' },
      { key: 'supplier', content: 'Supplier / Batch' },
      { key: 'expiry', content: 'Lot Expiry' },
      { key: 'blockers', content: 'Deterministic Blockers' },
    ],
  };

  const repairsRows = (data.repairs ?? []).map((r: any) => {
    const lozengeAppearance = r.allowed ? 'success' : 'removed';
    return {
      key: r.issueKey,
      cells: [
        {
          key: 'status',
          content: (
            <Lozenge appearance={lozengeAppearance} isBold>
              {r.allowed ? 'PASS' : 'BLOCKED'}
            </Lozenge>
          ),
        },
        { key: 'issue', content: r.issueKey },
        { key: 'part', content: `${r.partNumber} / ${r.serialNumber}` },
        { key: 'supplier', content: `${r.supplierId} / ${r.batchCode}` },
        { key: 'expiry', content: r.lotExpiryDate || '—' },
        {
          key: 'blockers',
          content: r.allowed ? 'Verified / Clear' : r.failureCodes.join(', '),
        },
      ],
    };
  });

  const batchesHead = {
    cells: [
      { key: 'status', content: 'Status' },
      { key: 'batch', content: 'Batch Code' },
      { key: 'reason', content: 'Directive / Reason' },
      { key: 'action', content: 'Actions' },
    ],
  };

  const batchesRows = (data.batches ?? []).map((b: any) => {
    const statusApp = b.status === 'QUARANTINED' ? 'removed' : 'success';
    return {
      key: b.batchCode,
      cells: [
        {
          key: 'status',
          content: (
            <Lozenge appearance={statusApp} isBold>
              {b.status}
            </Lozenge>
          ),
        },
        { key: 'batch', content: b.batchCode },
        { key: 'reason', content: b.reason },
        {
          key: 'action',
          content:
            b.status === 'QUARANTINED' ? (
              <Inline space="space.100">
                <Button
                  appearance="subtle"
                  onClick={() =>
                    onRunRecall(false, {
                      type: 'BATCH',
                      value: b.batchCode,
                      reason: b.reason,
                    })
                  }
                  isDisabled={busy}
                >
                  Inspect Exposure
                </Button>
                <Button
                  appearance="subtle"
                  onClick={() => onClearBatch(b.batchCode)}
                  isDisabled={busy}
                >
                  Clear Quarantine
                </Button>
              </Inline>
            ) : (
              '—'
            ),
        },
      ],
    };
  });

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading as="h2">PartGate Fleet Command — Project {data.projectKey}</Heading>
        <Text>
          Closed-loop repair provenance, recall blast-radius quarantine, and tamper-evident SHA-256
          receipt ledger (100% Runs on Atlassian — zero external egress).
        </Text>
        <Inline space="space.100" shouldWrap>
          <Lozenge appearance={chainOk ? 'success' : 'removed'} isBold>
            {chainOk ? 'HASH CHAIN INTACT' : 'CHAIN TAMPER DETECTED'}
          </Lozenge>
          <Badge appearance="primary">Tracked Repairs: {data.kpis.totalTrackedRepairs}</Badge>
          <Badge appearance="added">Verified Ledger: {data.kpis.verifiedLedgerCount}</Badge>
          <Badge appearance={data.kpis.activeBlockedCount > 0 ? 'removed' : 'added'}>
            Blocked: {data.kpis.activeBlockedCount}
          </Badge>
          <Badge appearance={data.kpis.quarantinedBatchesCount > 0 ? 'important' : 'default'}>
            Quarantined Batches: {data.kpis.quarantinedBatchesCount}
          </Badge>
          <Badge appearance={data.kpis.quarantinedSuppliersCount > 0 ? 'important' : 'default'}>
            Flagged Suppliers: {data.kpis.quarantinedSuppliersCount}
          </Badge>
        </Inline>
      </Stack>

      {isFreshSite && (
        <SectionMessage
          appearance="discovery"
          title="Fresh Site Detected — Load Guided Aviation MRO Demo Scenario"
        >
          <Stack space="space.100">
            <Text>
              Populate approved/flagged suppliers, a verified Receipt #1 on {data.projectKey}-1, a
              duplicate serial ({data.projectKey}-2), a flagged/expired lot ({data.projectKey}-3),
              and a clean open repair on BATCH-2026-Q4 ({data.projectKey}-4) in one click.
            </Text>
            <Box>
              <Button appearance="primary" onClick={onSeedDemo} isDisabled={busy}>
                Load Aviation MRO Demo Scenario
              </Button>
            </Box>
          </Stack>
        </SectionMessage>
      )}

      {statusMsg && (
        <SectionMessage appearance="information" title="Fleet Command Update">
          <Text>{statusMsg}</Text>
        </SectionMessage>
      )}

      <SectionMessage
        appearance={kpiAppearance}
        title="Cryptographic Ledger Telemetry"
      >
        <Stack space="space.100">
          <Text>
            Sharded Hash Chain Length: {data.chainVerification.length} | Head Hash:{' '}
            {data.chainVerification.headChainHash}
          </Text>
          <Inline space="space.100">
            <Button appearance="subtle" isDisabled={busy} onClick={handleRefresh}>
              Refresh Telemetry
            </Button>
            {!isFreshSite && (
              <Button appearance="subtle" isDisabled={busy} onClick={onSeedDemo}>
                Re-Seed Aviation MRO Demo
              </Button>
            )}
          </Inline>
        </Stack>
      </SectionMessage>

      <Stack space="space.150">
        <Heading as="h3">1. Batch & Supplier Recall Blast-Radius Engine</Heading>
        <Inline space="space.100">
          <Button
            appearance={batchBtnAppearance}
            onClick={selectBatchTarget}
            isDisabled={busy}
          >
            Target: BATCH
          </Button>
          <Button
            appearance={supplierBtnAppearance}
            onClick={selectSupplierTarget}
            isDisabled={busy}
          >
            Target: SUPPLIER
          </Button>
        </Inline>

        <Label labelFor="fc-target-value">
          {targetType === 'BATCH'
            ? 'Batch Code (e.g., BATCH-2026-Q4)'
            : 'Supplier ID (e.g., SUP-BAD-99)'}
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

        <Inline space="space.100">
          <Button appearance="default" onClick={handlePreviewRecall} isDisabled={busy}>
            Preview Blast Radius
          </Button>
          <Button appearance="danger" onClick={handleEnforceRecall} isDisabled={busy}>
            Quarantine & Block Fleet
          </Button>
        </Inline>
      </Stack>

      {blast && (
        <SectionMessage appearance={blastAppearance} title={blastTitle}>
          <Stack space="space.150">
            <Inline space="space.100" shouldWrap>
              <Lozenge appearance="inprogress" isBold>{"Total Impacted: " + blast.totalImpacted}</Lozenge>
              <Lozenge appearance="removed" isBold>
                Critical Field Recalls: {blast.closedFieldRecallsCount}
              </Lozenge>
              <Lozenge appearance="moved" isBold>
                Open Blocked Repairs: {blast.openBlockedRepairsCount}
              </Lozenge>
            </Inline>

            <DynamicTable
              head={blastHead}
              rows={blastRows}
              emptyView={<Text>No repairs match this recall target.</Text>}
            />

            {blast.totalImpacted > 0 && (
              <Inline space="space.100" shouldWrap>
                <Button appearance="primary" isDisabled={busy} onClick={onSpawnTickets}>
                  Auto-Spawn Linked Recall Tickets
                </Button>
                {blast.openBlockedRepairsCount > 0 && (
                  <Button appearance="warning" isDisabled={busy} onClick={onBroadcastNotice}>
                    Broadcast Warning to Open Tickets
                  </Button>
                )}
              </Inline>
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
              Created & Linked:{' '}
              {spawnResult.createdKeys?.length > 0 ? spawnResult.createdKeys.join(', ') : 'None'}
            </Text>
            {spawnResult.errors?.length > 0 && (
              <Text>Errors: {spawnResult.errors.join(' | ')}</Text>
            )}
          </Stack>
        </SectionMessage>
      )}

      {broadcastResult && (
        <SectionMessage
          appearance={broadcastAppearance}
          title="Fleet Quarantine Notice Broadcast"
        >
          <Stack space="space.100">
            <Text>
              Posted warning comment to:{' '}
              {broadcastResult.notifiedKeys?.length > 0
                ? broadcastResult.notifiedKeys.join(', ')
                : 'No open impacted tickets'}
            </Text>
            {broadcastResult.errors?.length > 0 && (
              <Text>Errors: {broadcastResult.errors.join(' | ')}</Text>
            )}
          </Stack>
        </SectionMessage>
      )}

      {data.batches?.length > 0 && (
        <Stack space="space.100">
          <Heading as="h3">2. Active Batch Quarantine Registry</Heading>
          <DynamicTable head={batchesHead} rows={batchesRows} />
        </Stack>
      )}

      <Stack space="space.150">
        <Heading as="h3">3. Tamper-Evident Ledger Verification & Auditor Export</Heading>
        <Inline space="space.100">
          <Button appearance="default" isDisabled={busy} onClick={onSimulateTamper}>
            Run Live Tamper-Detection Drill
          </Button>
          <Button appearance="primary" isDisabled={busy} onClick={onExportPack}>
            Generate Offline Audit Evidence Pack (JSON)
          </Button>
        </Inline>

        {tamperResult && (
          <SectionMessage
            appearance={tamperAppearance}
            title="Cryptographic Tamper-Detection Proof"
          >
            <Stack space="space.100">
              <Inline space="space.100">
                <Lozenge appearance="success" isBold>
                  BEFORE: {tamperResult.before.valid ? 'VALID' : 'INVALID'}
                </Lozenge>
                <Lozenge appearance="removed" isBold>
                  AFTER: {tamperResult.after.valid ? 'VALID' : 'TAMPER DETECTED'}
                </Lozenge>
              </Inline>
              <Text>
                Mode:{' '}
                {tamperResult.usedSyntheticSample
                  ? 'In-Memory Sample Chain (2 links)'
                  : 'Live Sharded Production Chain'}
              </Text>
              <Text>Mutation Tested: {tamperResult.mutationDescription}</Text>
              <Text>
                Broken at Sequence #{tamperResult.after.brokenAtSequence} | Live KVS Untouched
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
                {auditPack.valid ? 'VALID' : 'BROKEN'} | Offline CLI: node scripts/verify-pack.mjs
                audit-pack.json
              </Text>
              <Text>{auditPack.json}</Text>
            </Stack>
          </SectionMessage>
        )}
      </Stack>

      <Stack space="space.100">
        <Heading as="h3">4. Fleet Repair Register ({data.repairs.length})</Heading>
        <DynamicTable
          head={repairsHead}
          rows={repairsRows}
          emptyView={
            <Text>
              No repairs indexed yet. Click Load Aviation MRO Demo Scenario above or log a claim on
              any Jira repair ticket.
            </Text>
          }
        />
      </Stack>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <FleetCommandApp />
  </React.StrictMode>
);
