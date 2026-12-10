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
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load PartGate settings.');
    }
  };

  useEffect(() => {
    loadSummary();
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
      const res: any = await invoke('saveSettings', { approverGroupName, monitoredProjectKeys });
      if (res?.error) {
        setNotice({ tone: 'error', title: 'Settings not saved', lines: [res.error] });
        return;
      }
      setNotice({ tone: 'success', title: 'Settings saved', lines: [] });
      await loadSummary();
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
