import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  CodeBlock,
  DonutChart,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  Link,
  User,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const AGENT = { type: 'forge' as const, agentKey: 'partgate-investigator', agentName: 'PartGate Investigator' };

type Target = 'BATCH' | 'SUPPLIER';

interface PendingConfirm {
  title: string;
  body: string;
  confirmLabel: string;
  run: () => Promise<void>;
}

const FleetCommandApp = () => {
  const [data, setData] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [targetType, setTargetType] = useState<Target>('BATCH');
  const [targetValue, setTargetValue] = useState('BATCH-2026-Q4');
  const [reason, setReason] = useState('Airworthiness directive: suspected seal defect');
  const [blastResult, setBlastResult] = useState<any>(null);
  const [spawnResult, setSpawnResult] = useState<any>(null);
  const [broadcastResult, setBroadcastResult] = useState<any>(null);
  const [tamperResult, setTamperResult] = useState<any>(null);
  const [auditPack, setAuditPack] = useState<any>(null);
  const [seedResult, setSeedResult] = useState<any>(null);
  const [status, setStatus] = useState<{ tone: 'information' | 'error' | 'success'; text: string } | null>(null);
  const [pending, setPending] = useState<PendingConfirm | null>(null);
  const [goalsAtRisk, setGoalsAtRisk] = useState<any>(null);
  const [notifyResult, setNotifyResult] = useState<any>(null);
  const [coverage, setCoverage] = useState<any>(null);
  const [rovoEnabled, setRovoEnabled] = useState(false);

  const loadGoalsAtRisk = async (type: Target, value: string, why: string) => {
    setGoalsAtRisk({ loading: true });
    setNotifyResult(null);
    try {
      const res: any = await invoke('getGoalsAtRisk', { targetType: type, targetValue: value, reason: why });
      setGoalsAtRisk(res?.error ? { goals: [], errors: [res.error] } : res);
    } catch (err: any) {
      setGoalsAtRisk({ goals: [], errors: [err?.message || 'Goal lookup failed.'] });
    }
  };

  const loadDashboard = async (hydrateActiveBlast = true) => {
    try {
      const res: any = await invoke('getFleetDashboard');
      if (res?.error) {
        setLoadError(res.error);
        return;
      }
      setLoadError(null);
      setData(res);
      if (hydrateActiveBlast && res?.activeBlastRadius) {
        setBlastResult({ enforced: true, blastRadius: res.activeBlastRadius });
        setTargetType(res.activeBlastRadius.target.type);
        setTargetValue(res.activeBlastRadius.target.value);
        setReason(res.activeBlastRadius.target.reason);
      }
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load Fleet Command.');
    }
  };

  useEffect(() => {
    loadDashboard(true);
    rovo
      .isEnabled()
      .then((enabled) => setRovoEnabled(enabled === true))
      .catch(() => setRovoEnabled(false));
  }, []);

  /** Runs a resolver call with busy state and uniform error reporting. */
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setStatus(null);
    try {
      await fn();
    } catch (err: any) {
      setStatus({ tone: 'error', text: err?.message || String(err) });
    } finally {
      setBusy(false);
    }
  };

  const call = async (name: string, payload?: any) => {
    const res: any = await invoke(name, payload);
    if (res?.error) throw new Error(res.error);
    return res;
  };

  const confirmThen = (c: PendingConfirm) => setPending(c);

  const onSeedDemo = () =>
    run(async () => {
      setBlastResult(null);
      setSpawnResult(null);
      setBroadcastResult(null);
      const res = await call('seedDemoData');
      setSeedResult(res);
      setStatus({
        tone: res.seeded ? 'success' : 'error',
        text: res.seeded
          ? `Created ${res.createdIssues.length} demo repairs in ${res.projectKey}. Follow the guide below.`
          : `Demo seeding was incomplete: ${res.errors.join(' | ')}`,
      });
      await loadDashboard(false);
    });

  const onRunRecall = (enforceQuarantine: boolean, override?: { type: Target; value: string; reason: string }) =>
    run(async () => {
      const activeType = override?.type ?? targetType;
      const activeValue = override?.value ?? targetValue;
      const activeReason = override?.reason ?? reason;
      if (override) {
        setTargetType(activeType);
        setTargetValue(activeValue);
        setReason(activeReason);
      }
      setSpawnResult(null);
      setBroadcastResult(null);
      const res = await call('runRecallAnalysis', {
        targetType: activeType,
        targetValue: activeValue,
        reason: activeReason,
        enforceQuarantine,
      });
      setBlastResult(res);
      setStatus({
        tone: 'information',
        text: `${enforceQuarantine ? 'Quarantine enforced' : 'Blast radius computed'} for ${activeType} ${activeValue}: ${res.blastRadius.totalImpacted} repair(s) impacted.`,
      });
      if (res.blastRadius.totalImpacted > 0) {
        loadGoalsAtRisk(activeType, activeValue, activeReason);
      } else {
        setGoalsAtRisk(null);
      }
      await loadDashboard(false);
    });

  const onScanCoverage = () =>
    run(async () => {
      setCoverage(await call('getCoverageGaps'));
    });

  const onNotifyGoalOwners = () =>
    run(async () => {
      setNotifyResult(await call('notifyGoalOwners', { targetType, targetValue, reason }));
    });

  const onClearBatch = (batchCode: string) =>
    run(async () => {
      await call('clearBatchQuarantine', { batchCode });
      setBlastResult(null);
      setStatus({ tone: 'success', text: `Cleared the quarantine on ${batchCode}.` });
      await loadDashboard(false);
    });

  const onSpawnTickets = () =>
    run(async () => {
      setSpawnResult(await call('spawnRecallTickets', { targetType, targetValue, reason }));
    });

  const onBroadcastNotice = () =>
    run(async () => {
      setBroadcastResult(await call('broadcastRecallNotice', { targetType, targetValue, reason }));
    });

  const onSimulateTamper = () =>
    run(async () => {
      setTamperResult(await call('simulateTamperTest'));
    });

  const onExportPack = () =>
    run(async () => {
      setAuditPack(await call('exportAuditPack'));
    });

  if (loadError) {
    return (
      <SectionMessage appearance="error" title="Fleet Command could not load">
        <Stack space="space.100">
          <Text>{loadError}</Text>
          <Box>
            <Button onClick={() => loadDashboard(true)}>Retry</Button>
          </Box>
        </Stack>
      </SectionMessage>
    );
  }

  if (!data) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" label="Loading" />
        <Text>Loading PartGate Fleet Command...</Text>
      </Inline>
    );
  }

  const admin = data.canAdminister === true;
  const chainOk = data.chainVerification?.valid === true;
  const isFreshSite = data.kpis.totalTrackedRepairs === 0 && data.suppliers.length === 0;
  const blast = blastResult?.blastRadius;

  const blastRows = (blast?.impactedItems ?? []).map((item: any) => ({
    key: item.issueKey,
    cells: [
      { key: 'issue', content: item.issueKey },
      {
        key: 'severity',
        content: (
          <Lozenge appearance={item.severity === 'CRITICAL_FIELD_RECALL' ? 'removed' : 'moved'} isBold>
            {item.severity}
          </Lozenge>
        ),
      },
      { key: 'part', content: `${item.partNumber} / ${item.serialNumber}` },
      { key: 'supplier', content: `${item.supplierId} / ${item.batchCode}` },
      { key: 'state', content: item.state },
    ],
  }));

  const repairsRows = (data.repairs ?? []).map((r: any) => ({
    key: r.issueKey,
    cells: [
      {
        key: 'status',
        content: (
          <Lozenge appearance={r.allowed ? 'success' : 'removed'} isBold>
            {r.allowed ? 'READY' : 'BLOCKED'}
          </Lozenge>
        ),
      },
      { key: 'issue', content: r.issueKey },
      { key: 'part', content: `${r.partNumber} / ${r.serialNumber}` },
      { key: 'supplier', content: `${r.supplierId} / ${r.batchCode}` },
      { key: 'expiry', content: r.lotExpiryDate || '-' },
      { key: 'blockers', content: r.allowed ? (r.receiptHash ? 'Receipted' : 'Clear') : r.failureCodes.join(', ') },
    ],
  }));

  const batchesRows = (data.batches ?? []).map((b: any) => ({
    key: b.batchCode,
    cells: [
      {
        key: 'status',
        content: (
          <Lozenge appearance={b.status === 'QUARANTINED' ? 'removed' : 'success'} isBold>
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
                isDisabled={busy}
                onClick={() => onRunRecall(false, { type: 'BATCH', value: b.batchCode, reason: b.reason })}
              >
                Inspect exposure
              </Button>
              {admin && (
                <Button
                  appearance="subtle"
                  isDisabled={busy}
                  onClick={() =>
                    confirmThen({
                      title: `Clear quarantine on ${b.batchCode}?`,
                      body: 'Open repairs using this batch will no longer be blocked by QUARANTINED_BATCH.',
                      confirmLabel: 'Clear quarantine',
                      run: () => onClearBatch(b.batchCode),
                    })
                  }
                >
                  Clear quarantine
                </Button>
              )}
            </Inline>
          ) : (
            '-'
          ),
      },
    ],
  }));

  return (
    <Stack space="space.300">
      <ModalTransition>
        {pending && (
          <Modal onClose={() => setPending(null)}>
            <ModalHeader>
              <ModalTitle>{pending.title}</ModalTitle>
            </ModalHeader>
            <ModalBody>
              <Text>{pending.body}</Text>
            </ModalBody>
            <ModalFooter>
              <Button appearance="subtle" onClick={() => setPending(null)}>
                Cancel
              </Button>
              <Button
                appearance="danger"
                onClick={async () => {
                  const action = pending;
                  setPending(null);
                  await action.run();
                }}
              >
                {pending.confirmLabel}
              </Button>
            </ModalFooter>
          </Modal>
        )}
      </ModalTransition>

      <Stack space="space.100">
        <Heading as="h2">PartGate Fleet Command</Heading>
        <Text>
          Site-wide repair provenance, recall blast radius, and a tamper-evident SHA-256 receipt ledger. Runs entirely
          on Atlassian with no external egress.
        </Text>
        <Inline space="space.100" shouldWrap>
          <Lozenge appearance={chainOk ? 'success' : 'removed'} isBold>
            {chainOk ? 'HASH CHAIN INTACT' : 'CHAIN TAMPER DETECTED'}
          </Lozenge>
          <Badge appearance="primary">Tracked repairs: {data.kpis.totalTrackedRepairs}</Badge>
          <Badge appearance="added">Ready to close: {data.kpis.readyToCloseCount}</Badge>
          <Badge appearance={data.kpis.activeBlockedCount > 0 ? 'removed' : 'added'}>
            Blocked: {data.kpis.activeBlockedCount}
          </Badge>
          <Badge appearance="default">Locked serials: {data.kpis.verifiedLedgerCount}</Badge>
          <Badge appearance={data.kpis.quarantinedBatchesCount > 0 ? 'important' : 'default'}>
            Quarantined batches: {data.kpis.quarantinedBatchesCount}
          </Badge>
          <Badge appearance={data.kpis.quarantinedSuppliersCount > 0 ? 'important' : 'default'}>
            Flagged suppliers: {data.kpis.quarantinedSuppliersCount}
          </Badge>
        </Inline>
        {data.hiddenRepairsCount > 0 && (
          <Text>{data.hiddenRepairsCount} repair(s) in projects you cannot browse are hidden.</Text>
        )}
        {!admin && (
          <Text>
            You can preview exposure. Quarantine, recall tickets, notices, seeding, and audit export need project
            admin rights.
          </Text>
        )}
      </Stack>

      {status && (
        <SectionMessage appearance={status.tone} title="Fleet Command">
          <Text>{status.text}</Text>
        </SectionMessage>
      )}

      {isFreshSite && (
        <SectionMessage appearance="discovery" title="New here? Load the guided aviation MRO demo">
          <Stack space="space.100">
            <Text>
              Creates 5 real repair tickets in {data.projectKey}: a verified repair with a minted receipt, a reused
              serial, a grey-market supplier with an expired lot, a clean part awaiting your sign-off, and a four-eyes
              trap.
            </Text>
            <Box>
              <Button appearance="primary" onClick={onSeedDemo} isDisabled={busy || !admin}>
                Load demo scenario
              </Button>
            </Box>
          </Stack>
        </SectionMessage>
      )}

      {seedResult?.demoGuide?.length > 0 && (
        <SectionMessage appearance="success" title="Demo walkthrough">
          <Stack space="space.050">
            {seedResult.createdIssues.map((i: any) => (
              <Text key={i.key}>
                {i.key}: {i.scenario}. {i.expected}
              </Text>
            ))}
            {seedResult.demoGuide.map((line: string, idx: number) => (
              <Text key={String(idx)}>{line}</Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      <Inline space="space.400" shouldWrap alignBlock="start">
        {data.blockerChart?.length > 0 && (
          <Box>
            <DonutChart
              title="Open blockers by code"
              data={data.blockerChart}
              colorAccessor="code"
              valueAccessor="count"
              labelAccessor="code"
              width={360}
              height={260}
            />
          </Box>
        )}
        <SectionMessage appearance={chainOk ? 'success' : 'error'} title="Receipt ledger">
          <Stack space="space.100">
            <Text>Chain length: {data.chainVerification.length}</Text>
            <Text>Head hash: {data.chainVerification.headChainHash}</Text>
            {!chainOk && data.chainVerification.errors?.slice(0, 3).map((e: string, idx: number) => (
              <Text key={String(idx)}>{e}</Text>
            ))}
            <Inline space="space.100">
              <Button appearance="subtle" isDisabled={busy} onClick={() => loadDashboard(true)}>
                Refresh
              </Button>
              {!isFreshSite && admin && (
                <Button
                  appearance="subtle"
                  isDisabled={busy}
                  onClick={() =>
                    confirmThen({
                      title: 'Create another demo scenario?',
                      body: `This creates 5 more demo tickets in ${data.projectKey} and resets BATCH-2026-Q4 to CLEARED. Existing tickets and receipts are kept.`,
                      confirmLabel: 'Create demo tickets',
                      run: onSeedDemo,
                    })
                  }
                >
                  Load demo again
                </Button>
              )}
            </Inline>
          </Stack>
        </SectionMessage>
      </Inline>

      <Stack space="space.150">
        <Heading as="h3">1. Recall blast radius</Heading>
        <Inline space="space.100">
          <Button
            appearance={targetType === 'BATCH' ? 'primary' : 'default'}
            isDisabled={busy}
            onClick={() => {
              setTargetType('BATCH');
              setTargetValue('BATCH-2026-Q4');
            }}
          >
            Target: batch
          </Button>
          <Button
            appearance={targetType === 'SUPPLIER' ? 'primary' : 'default'}
            isDisabled={busy}
            onClick={() => {
              setTargetType('SUPPLIER');
              setTargetValue('SUP-BAD-99');
            }}
          >
            Target: supplier
          </Button>
        </Inline>
        <Label labelFor="fc-target-value">
          {targetType === 'BATCH' ? 'Batch code (e.g. BATCH-2026-Q4)' : 'Supplier ID (e.g. SUP-BAD-99)'}
        </Label>
        <Textfield id="fc-target-value" value={targetValue} onChange={(e: any) => setTargetValue(e?.target?.value ?? '')} />
        <Label labelFor="fc-reason">Recall directive or reason</Label>
        <Textfield id="fc-reason" value={reason} onChange={(e: any) => setReason(e?.target?.value ?? '')} />
        <Inline space="space.100">
          <Button appearance="default" onClick={() => onRunRecall(false)} isDisabled={busy}>
            Preview blast radius
          </Button>
          {admin && (
            <Button
              appearance="danger"
              isDisabled={busy}
              onClick={() =>
                confirmThen({
                  title: `Quarantine ${targetType.toLowerCase()} ${targetValue}?`,
                  body:
                    targetType === 'BATCH'
                      ? 'Every open repair using this batch will be hard-blocked from closing (QUARANTINED_BATCH).'
                      : 'This supplier will be FLAGGED and every open repair using it will be hard-blocked (FLAGGED_SUPPLIER).',
                  confirmLabel: 'Quarantine and block',
                  run: () => onRunRecall(true),
                })
              }
            >
              Quarantine and block fleet
            </Button>
          )}
        </Inline>
      </Stack>

      {blast && (
        <SectionMessage
          appearance={blast.totalImpacted > 0 ? 'warning' : 'information'}
          title={`Blast radius: ${blast.target.type} ${blast.target.value}`}
        >
          <Stack space="space.150">
            <Inline space="space.100" shouldWrap>
              <Lozenge appearance="inprogress" isBold>
                {`Total impacted: ${blast.totalImpacted}`}
              </Lozenge>
              <Lozenge appearance="removed" isBold>
                {`Critical field recalls: ${blast.closedFieldRecallsCount}`}
              </Lozenge>
              <Lozenge appearance="moved" isBold>
                {`Open blocked repairs: ${blast.openBlockedRepairsCount}`}
              </Lozenge>
            </Inline>
            {blast.hiddenImpactedCount > 0 && (
              <Text>{blast.hiddenImpactedCount} more impacted repair(s) are in projects you cannot browse.</Text>
            )}
            <DynamicTable
              head={{
                cells: [
                  { key: 'issue', content: 'Issue' },
                  { key: 'severity', content: 'Severity' },
                  { key: 'part', content: 'Part / Serial' },
                  { key: 'supplier', content: 'Supplier / Batch' },
                  { key: 'state', content: 'State' },
                ],
              }}
              rows={blastRows}
              emptyView={<Text>No repairs match this recall target.</Text>}
            />
            {admin && blast.totalImpacted > 0 && (
              <Inline space="space.100" shouldWrap>
                <Button appearance="primary" isDisabled={busy} onClick={onSpawnTickets}>
                  Create linked recall tickets
                </Button>
                {blast.openBlockedRepairsCount > 0 && (
                  <Button appearance="warning" isDisabled={busy} onClick={onBroadcastNotice}>
                    Warn open tickets
                  </Button>
                )}
              </Inline>
            )}
            {rovoEnabled && blast.totalImpacted > 0 && (
              <Box>
                <Button
                  appearance="subtle"
                  onClick={() =>
                    rovo
                      .open({
                        ...AGENT,
                        prompt: `Brief me on the recall of ${blast.target.type} ${blast.target.value} (${blast.target.reason}). Use preview-recall-blast-radius, then summarize parts already in service, open repairs that will be blocked, and the supplier history.`,
                      })
                      .catch(() => undefined)
                  }
                >
                  Ask PartGate Investigator for a recall briefing
                </Button>
              </Box>
            )}
          </Stack>
        </SectionMessage>
      )}

      {blast && goalsAtRisk && (
        <SectionMessage
          appearance={goalsAtRisk.goals?.length > 0 ? 'warning' : 'information'}
          title="Goals at risk (Teamwork Graph)"
        >
          <Stack space="space.100">
            {goalsAtRisk.loading ? (
              <Inline space="space.100" alignBlock="center">
                <Spinner size="small" label="Loading" />
                <Text>Finding company goals linked to the impacted repairs...</Text>
              </Inline>
            ) : goalsAtRisk.goals?.length > 0 ? (
              <>
                {goalsAtRisk.goals.map((g: any) => (
                  <Inline key={g.id} space="space.100" alignBlock="center" shouldWrap>
                    {g.url ? <Link href={g.url} openNewTab>{`${g.key ? `${g.key}: ` : ''}${g.name}`}</Link> : <Text>{g.name}</Text>}
                    <Text>via {g.issueKeys.join(', ')}</Text>
                    {g.ownerAccountId ? (
                      <Inline space="space.050" alignBlock="center">
                        <Text>Owner:</Text>
                        <User accountId={g.ownerAccountId} />
                      </Inline>
                    ) : (
                      <Text>Owner unknown</Text>
                    )}
                  </Inline>
                ))}
                {admin && goalsAtRisk.goals.some((g: any) => g.ownerAccountId) && (
                  <Box>
                    <Button appearance="warning" isDisabled={busy} onClick={onNotifyGoalOwners}>
                      Notify goal owners
                    </Button>
                  </Box>
                )}
                {notifyResult && (
                  <Text>
                    {notifyResult.notified?.length > 0
                      ? `Posted alerts on ${notifyResult.notified.map((n: any) => n.issueKey).join(', ')}.`
                      : 'No new alerts were needed.'}
                    {notifyResult.skipped?.length > 0 ? ` Already notified: ${notifyResult.skipped.join(', ')}.` : ''}
                    {notifyResult.errors?.length > 0 ? ` Errors: ${notifyResult.errors.join(' | ')}` : ''}
                  </Text>
                )}
              </>
            ) : (
              <Text>
                None of the {goalsAtRisk.scanned ?? 0} impacted repair(s) checked are linked to a goal.
              </Text>
            )}
            {goalsAtRisk.errors?.length > 0 && <Text>Graph note: {goalsAtRisk.errors.join(' | ')}</Text>}
          </Stack>
        </SectionMessage>
      )}

      {spawnResult && (
        <SectionMessage
          appearance={spawnResult.errors?.length > 0 ? 'warning' : 'success'}
          title="Recall remediation tickets"
        >
          <Stack space="space.100">
            <Text>
              Created and linked: {spawnResult.createdKeys?.length > 0 ? spawnResult.createdKeys.join(', ') : 'none'}
            </Text>
            {spawnResult.errors?.length > 0 && <Text>Notes: {spawnResult.errors.join(' | ')}</Text>}
          </Stack>
        </SectionMessage>
      )}

      {broadcastResult && (
        <SectionMessage
          appearance={broadcastResult.errors?.length > 0 ? 'warning' : 'success'}
          title="Quarantine notice"
        >
          <Stack space="space.100">
            <Text>
              Commented on:{' '}
              {broadcastResult.notifiedKeys?.length > 0 ? broadcastResult.notifiedKeys.join(', ') : 'no open tickets'}
            </Text>
            {broadcastResult.errors?.length > 0 && <Text>Errors: {broadcastResult.errors.join(' | ')}</Text>}
          </Stack>
        </SectionMessage>
      )}

      {data.batches?.length > 0 && (
        <Stack space="space.100">
          <Heading as="h3">2. Batch quarantine registry</Heading>
          <DynamicTable
            head={{
              cells: [
                { key: 'status', content: 'Status' },
                { key: 'batch', content: 'Batch code' },
                { key: 'reason', content: 'Directive / reason' },
                { key: 'action', content: 'Actions' },
              ],
            }}
            rows={batchesRows}
          />
        </Stack>
      )}

      <Stack space="space.150">
        <Heading as="h3">3. Coverage gaps (Teamwork Graph)</Heading>
        <Text>
          Scans up to 100 recent work items in {data.projectKey} through Teamwork Graph and lists those whose text
          mentions a serial, supplier, or batch but that have no PartGate claim. These repairs would skip the gate.
        </Text>
        <Box>
          <Button appearance="default" isDisabled={busy} onClick={onScanCoverage}>
            Scan project coverage
          </Button>
        </Box>
        {coverage && (
          <SectionMessage
            appearance={coverage.gaps?.length > 0 ? 'warning' : 'success'}
            title={`${coverage.gaps?.length ?? 0} untracked repair(s) in ${coverage.scanned ?? 0} work items scanned`}
          >
            <Stack space="space.100">
              <Text>Already tracked by PartGate: {coverage.tracked ?? 0}</Text>
              <DynamicTable
                head={{
                  cells: [
                    { key: 'issue', content: 'Issue' },
                    { key: 'summary', content: 'Summary' },
                    { key: 'status', content: 'Status' },
                    { key: 'found', content: 'Found in text' },
                  ],
                }}
                rows={(coverage.gaps ?? []).map((g: any) => ({
                  key: g.issueKey,
                  cells: [
                    { key: 'issue', content: g.issueKey },
                    { key: 'summary', content: g.summary },
                    { key: 'status', content: g.statusName },
                    {
                      key: 'found',
                      content: [g.serialNumber, g.supplierId, g.batchCode].filter(Boolean).join(' / '),
                    },
                  ],
                }))}
                emptyView={<Text>Every repair that mentions a part is tracked.</Text>}
              />
              {coverage.errors?.length > 0 && <Text>Graph note: {coverage.errors.join(' | ')}</Text>}
            </Stack>
          </SectionMessage>
        )}
      </Stack>

      <Stack space="space.150">
        <Heading as="h3">4. Tamper evidence and auditor export</Heading>
        <Inline space="space.100">
          <Button appearance="default" isDisabled={busy} onClick={onSimulateTamper}>
            Run tamper-detection drill
          </Button>
          {admin && (
            <Button appearance="primary" isDisabled={busy} onClick={onExportPack}>
              Export audit evidence pack
            </Button>
          )}
        </Inline>

        {tamperResult && (
          <SectionMessage
            appearance={tamperResult.before?.valid && !tamperResult.after?.valid ? 'success' : 'warning'}
            title="Tamper-detection proof"
          >
            <Stack space="space.100">
              <Inline space="space.100">
                <Lozenge appearance="success" isBold>
                  {`BEFORE: ${tamperResult.before.valid ? 'VALID' : 'INVALID'}`}
                </Lozenge>
                <Lozenge appearance="removed" isBold>
                  {`AFTER: ${tamperResult.after.valid ? 'VALID' : 'TAMPER DETECTED'}`}
                </Lozenge>
              </Inline>
              <Text>
                Chain: {tamperResult.usedSyntheticSample ? 'in-memory 2-link sample (no receipts yet)' : 'live receipt chain'}
              </Text>
              <Text>{tamperResult.mutationDescription}</Text>
              <Text>Broken at sequence #{tamperResult.after.brokenAtSequence}</Text>
              {tamperResult.after.errors?.map((e: string, idx: number) => (
                <Text key={String(idx)}>{e}</Text>
              ))}
            </Stack>
          </SectionMessage>
        )}

        {auditPack && (
          <SectionMessage appearance="information" title="Audit evidence pack">
            <Stack space="space.100">
              <Text>
                {auditPack.receiptsCount} receipt(s), chain {auditPack.valid ? 'VALID' : 'BROKEN'}. Copy the JSON below
                into audit-pack.json, then run: node scripts/verify-pack.mjs audit-pack.json --public-key shop.pem (copy
                shop.pem, the site Ed25519 public key, from PartGate Admin & Demo)
              </Text>
              <CodeBlock language="json" text={auditPack.json} showLineNumbers={false} />
            </Stack>
          </SectionMessage>
        )}
      </Stack>

      <Stack space="space.100">
        <Heading as="h3">5. Repair register ({data.repairs.length})</Heading>
        <DynamicTable
          head={{
            cells: [
              { key: 'status', content: 'Gate' },
              { key: 'issue', content: 'Issue' },
              { key: 'part', content: 'Part / Serial' },
              { key: 'supplier', content: 'Supplier / Batch' },
              { key: 'expiry', content: 'Lot expiry' },
              { key: 'blockers', content: 'Blockers' },
            ],
          }}
          rows={repairsRows}
          rowsPerPage={15}
          emptyView={<Text>No repairs tracked yet. Load the demo scenario or log a part claim on any repair ticket.</Text>}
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
