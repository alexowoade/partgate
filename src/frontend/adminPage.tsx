import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  Checkbox,
  CodeBlock,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const STATUS_OPTIONS = [
  { label: 'APPROVED', value: 'APPROVED' },
  { label: 'FLAGGED', value: 'FLAGGED' },
  { label: 'SUSPENDED', value: 'SUSPENDED' },
];

type Notice = { tone: 'success' | 'error' | 'warning'; title: string; lines: string[] } | null;

const App = () => {
  const [summary, setSummary] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const [approverGroupName, setApproverGroupName] = useState('');
  const [monitoredProjectKeys, setMonitoredProjectKeys] = useState('');

  const [supplierId, setSupplierId] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierStatus, setSupplierStatus] = useState(STATUS_OPTIONS[0]);
  const [supplierReason, setSupplierReason] = useState('');

  const [projectKey, setProjectKey] = useState('');
  const [seedResult, setSeedResult] = useState<any>(null);

  const [graphPublishProjectKeys, setGraphPublishProjectKeys] = useState('');
  const [graphAcknowledged, setGraphAcknowledged] = useState(false);
  const [connector, setConnector] = useState<any>(null);

  const loadConnector = async () => {
    try {
      const res: any = await invoke('getConnectorStatus');
      setConnector(res?.error ? { error: res.error } : res);
    } catch (err: any) {
      setConnector({ error: err?.message || 'Could not read the connector status.' });
    }
  };

  const loadSummary = async () => {
    try {
      const data: any = await invoke('getAdminSummary');
      if (data?.error) {
        setLoadError(data.error);
        return;
      }
      setLoadError(null);
      setSummary(data);
      setApproverGroupName(data.settings?.approverGroupName ?? '');
      setMonitoredProjectKeys((data.settings?.monitoredProjectKeys ?? []).join(', '));
      setGraphPublishProjectKeys((data.settings?.graphPublishProjectKeys ?? []).join(', '));
      setGraphAcknowledged(Boolean(data.settings?.graphPublishAcknowledgedAt));
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load PartGate settings.');
    }
  };

  useEffect(() => {
    loadSummary();
    loadConnector();
  }, []);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
    } catch (err: any) {
      setNotice({ tone: 'error', title: 'Request failed', lines: [err?.message || String(err)] });
    } finally {
      setBusy(false);
    }
  };

  const onSaveSettings = () =>
    run(async () => {
      const res: any = await invoke('saveSettings', {
        approverGroupName,
        monitoredProjectKeys,
        graphPublishProjectKeys,
        graphPublishAcknowledged: graphAcknowledged,
      });
      if (res?.error) {
        setNotice({ tone: 'error', title: 'Settings not saved', lines: [res.error] });
        return;
      }
      const sync = res.graphSync;
      setNotice({
        tone: sync?.errors?.length ? 'warning' : 'success',
        title: 'Settings saved',
        lines: sync?.skipped?.includes('NOT_CONNECTED')
          ? []
          : [
              `Teamwork Graph: published ${sync?.published ?? 0}, removed ${sync?.deleted ?? 0}.`,
              ...(sync?.errors ?? []),
            ],
      });
      await Promise.all([loadSummary(), loadConnector()]);
    });

  const onSyncGraph = () =>
    run(async () => {
      const res: any = await invoke('syncGraphConnector');
      if (res?.error) {
        setNotice({ tone: 'error', title: 'Sync failed', lines: [res.error] });
        return;
      }
      setNotice(
        res.skipped?.includes('NOT_CONNECTED')
          ? { tone: 'warning', title: 'Not connected yet', lines: ['Connect PartGate in Atlassian Administration first.'] }
          : {
              tone: res.errors?.length ? 'warning' : 'success',
              title: 'Teamwork Graph sync finished',
              lines: [`Published ${res.published}, removed ${res.deleted}.`, ...(res.errors ?? [])],
            }
      );
      await loadConnector();
    });

  const onSaveSupplier = () =>
    run(async () => {
      const res: any = await invoke('upsertSupplier', {
        supplierId,
        name: supplierName,
        status: supplierStatus.value,
        reason: supplierReason,
      });
      if (res?.error) {
        setNotice({ tone: 'error', title: 'Supplier not saved', lines: [res.error] });
        return;
      }
      setNotice({
        tone: 'success',
        title: `Saved ${res.supplier.supplierId}`,
        lines: ['Open repairs using this supplier are re-evaluated on their next check.'],
      });
      setSupplierId('');
      setSupplierName('');
      setSupplierReason('');
      setSupplierStatus(STATUS_OPTIONS[0]);
      await loadSummary();
    });

  const onSeed = () =>
    run(async () => {
      setSeedResult(null);
      const res: any = await invoke('seedDemo', { projectKey });
      if (res?.error) {
        setNotice({ tone: 'error', title: 'Demo not seeded', lines: [res.error] });
        return;
      }
      setSeedResult(res);
      await loadSummary();
    });

  const editSupplier = (s: any) => {
    setSupplierId(s.supplierId);
    setSupplierName(s.name);
    setSupplierStatus(STATUS_OPTIONS.find((o) => o.value === s.status) ?? STATUS_OPTIONS[0]);
    setSupplierReason(s.reason ?? '');
  };

  if (loadError) {
    return (
      <SectionMessage title="PartGate admin could not load" appearance="error">
        <Stack space="space.100">
          <Text>{loadError}</Text>
          <Box>
            <Button onClick={loadSummary}>Retry</Button>
          </Box>
        </Stack>
      </SectionMessage>
    );
  }

  if (!summary) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" label="Loading" />
        <Text>Loading PartGate admin...</Text>
      </Inline>
    );
  }

  const supplierRows = (summary.suppliers ?? []).map((s: any) => ({
    key: s.supplierId,
    cells: [
      {
        key: 'status',
        content: (
          <Lozenge appearance={s.status === 'APPROVED' ? 'success' : 'removed'} isBold>
            {s.status}
          </Lozenge>
        ),
      },
      { key: 'id', content: s.supplierId },
      { key: 'name', content: s.name },
      { key: 'reason', content: s.reason ?? '-' },
      {
        key: 'edit',
        content: (
          <Button appearance="subtle" onClick={() => editSupplier(s)} isDisabled={busy}>
            Edit
          </Button>
        ),
      },
    ],
  }));

  return (
    <Stack space="space.400">
      <Stack space="space.100">
        <Heading as="h2">PartGate administration</Heading>
        <Inline space="space.100" shouldWrap>
          <Badge appearance="primary">Suppliers: {summary.supplierCount}</Badge>
          <Badge appearance="default">Locked serials: {summary.ledgerCount}</Badge>
          <Badge appearance={summary.quarantinedBatchCount > 0 ? 'important' : 'default'}>
            Quarantined batches: {summary.quarantinedBatchCount}
          </Badge>
          <Lozenge appearance={summary.chainValid ? 'success' : 'removed'} isBold>
            {summary.chainValid ? `Receipt chain intact (${summary.chainLength})` : 'Receipt chain broken'}
          </Lozenge>
        </Inline>
      </Stack>

      {notice && (
        <SectionMessage title={notice.title} appearance={notice.tone}>
          <Stack space="space.050">
            {notice.lines.map((l, idx) => (
              <Text key={String(idx)}>{l}</Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      <SectionMessage title="Setup checklist" appearance="information">
        <Stack space="space.050">
          <Text>1. Register your approved suppliers below (or load the demo).</Text>
          <Text>
            2. In Jira settings, open Work items, then Workflows. Edit the workflow of your repair project, select the
            transition to Done, and add the "PartGate Repair Close Validator" validator. Publish the workflow.
          </Text>
          <Text>3. Optional: restrict second-person sign-off to a QA group and limit the auto-warning trigger to specific projects.</Text>
        </Stack>
      </SectionMessage>

      <Stack space="space.150">
        <Heading as="h3">Sign-off policy and trigger scope</Heading>
        <Label labelFor="pg-approver-group">Approver group (leave empty to allow anyone with Transition Issues permission)</Label>
        <Textfield
          id="pg-approver-group"
          placeholder="e.g. qa-inspectors"
          value={approverGroupName}
          onChange={(e: any) => setApproverGroupName(e?.target?.value ?? '')}
        />
        <Label labelFor="pg-monitored">Projects watched by the early-warning trigger (comma separated, empty means all)</Label>
        <Textfield
          id="pg-monitored"
          placeholder="e.g. REP, MRO"
          value={monitoredProjectKeys}
          onChange={(e: any) => setMonitoredProjectKeys(e?.target?.value ?? '')}
        />
        <Box>
          <Button appearance="primary" onClick={onSaveSettings} isDisabled={busy}>
            Save settings
          </Button>
        </Box>
      </Stack>

      <Stack space="space.150">
        <Heading as="h3">Teamwork Graph connector</Heading>
        <Text>
          Publishes verified repair receipts and active recall advisories to Teamwork Graph, so anyone can ask Rovo
          Search or Rovo Chat where a serial is installed or what a recall affects. Each receipt is linked to its Jira
          work item.
        </Text>
        {connector?.error ? (
          <Text>Status unavailable: {connector.error}</Text>
        ) : connector ? (
          <Inline space="space.100" shouldWrap alignBlock="center">
            <Lozenge appearance={connector.connected ? 'success' : 'default'} isBold>
              {connector.connected ? 'CONNECTED' : 'NOT CONNECTED'}
            </Lozenge>
            <Badge appearance="primary">Receipts published: {connector.publishedReceipts}</Badge>
            <Badge appearance="important">Advisories published: {connector.publishedAdvisories}</Badge>
          </Inline>
        ) : (
          <Spinner size="small" label="Loading" />
        )}
        {connector && !connector.connected && !connector.error && (
          <Text>
            To connect: Atlassian Administration, then Apps, then Sites, your site, Connected apps, PartGate, then the
            Connections tab, and click Connect. Every other PartGate feature works without it.
          </Text>
        )}
        <Label labelFor="pg-graph-projects">Projects whose receipts may be published (comma separated)</Label>
        <Textfield
          id="pg-graph-projects"
          placeholder="e.g. REP"
          value={graphPublishProjectKeys}
          onChange={(e: any) => setGraphPublishProjectKeys(e?.target?.value ?? '')}
        />
        <Checkbox
          value="ack"
          isChecked={graphAcknowledged}
          onChange={(e: any) => setGraphAcknowledged(Boolean(e?.target?.checked))}
          label="I understand that published receipts are visible to everyone on this site in Rovo Search and Chat (part, serial, supplier, batch, dates, and receipt hashes; no names or ticket text)."
        />
        <Inline space="space.100">
          <Button appearance="primary" onClick={onSaveSettings} isDisabled={busy}>
            Save publishing settings
          </Button>
          <Button appearance="default" onClick={onSyncGraph} isDisabled={busy || !connector?.connected}>
            Sync now
          </Button>
        </Inline>
      </Stack>

      <Stack space="space.150">
        <Heading as="h3">Supplier directory</Heading>
        <DynamicTable
          head={{
            cells: [
              { key: 'status', content: 'Status' },
              { key: 'id', content: 'Supplier ID' },
              { key: 'name', content: 'Name' },
              { key: 'reason', content: 'Reason' },
              { key: 'edit', content: '' },
            ],
          }}
          rows={supplierRows}
          emptyView={<Text>No suppliers yet. Add one below or load the demo.</Text>}
        />
        <Label labelFor="pg-sup-id">Supplier ID</Label>
        <Textfield id="pg-sup-id" placeholder="SUP-OEM-01" value={supplierId} onChange={(e: any) => setSupplierId(e?.target?.value ?? '')} />
        <Label labelFor="pg-sup-name">Name</Label>
        <Textfield id="pg-sup-name" value={supplierName} onChange={(e: any) => setSupplierName(e?.target?.value ?? '')} />
        <Label labelFor="pg-sup-status">Status</Label>
        <Select
          inputId="pg-sup-status"
          options={STATUS_OPTIONS}
          value={supplierStatus}
          onChange={(opt: any) => setSupplierStatus(opt ?? STATUS_OPTIONS[0])}
        />
        <Label labelFor="pg-sup-reason">Reason (required when flagged or suspended)</Label>
        <Textfield id="pg-sup-reason" value={supplierReason} onChange={(e: any) => setSupplierReason(e?.target?.value ?? '')} />
        <Box>
          <Button appearance="default" onClick={onSaveSupplier} isDisabled={busy}>
            Save supplier
          </Button>
        </Box>
      </Stack>
      {summary?.signingKey && (
        <Stack space="space.150">
          <Heading as="h3">Cryptographic signing identity (Ed25519)</Heading>
          <Text>
            Receipts minted on this site are signed with a site-unique Ed25519 private key sealed in
            Forge Secret Store (Key ID: {summary.signingKey.keyId}). Share this public key once with
            airlines, OEMs, or regulators so they can verify exported proofs offline with:
            node scripts/verify-pack.mjs proof.json --public-key shop.pem
          </Text>
          <CodeBlock text={summary.signingKey.publicKeyPem} />
        </Stack>
      )}


      <Stack space="space.150">
        <Heading as="h3">Guided demo</Heading>
        <Text>
          Creates 5 real repair tickets in the project you enter, registers demo suppliers, and mints one verified
          receipt. Safe to run more than once.
        </Text>
        <Label labelFor="pg-project-key">Jira project key</Label>
        <Textfield id="pg-project-key" placeholder="REP" value={projectKey} onChange={(e: any) => setProjectKey(e?.target?.value ?? '')} />
        <Box>
          <Button appearance="primary" onClick={onSeed} isDisabled={busy || !projectKey.trim()}>
            {busy ? 'Working...' : 'Load demo scenario'}
          </Button>
        </Box>
      </Stack>

      {seedResult && (
        <SectionMessage
          title={seedResult.seeded ? 'Demo ready' : 'Demo partly created'}
          appearance={seedResult.seeded ? 'success' : 'warning'}
        >
          <Stack space="space.100">
            {seedResult.createdIssues?.map((item: any) => (
              <Text key={item.key}>
                {item.key}: {item.scenario}. {item.expected}
              </Text>
            ))}
            {seedResult.demoGuide?.map((line: string, idx: number) => (
              <Text key={`g-${idx}`}>{line}</Text>
            ))}
            {seedResult.errors?.map((e: string, idx: number) => (
              <Text key={`e-${idx}`}>Error: {e}</Text>
            ))}
          </Stack>
        </SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
