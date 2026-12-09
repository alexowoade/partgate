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

const App = () => {
  const [state, setState] = useState<any>(null);
  const [graphAudit, setGraphAudit] = useState<any>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [partNumber, setPartNumber] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [batchCode, setBatchCode] = useState('');
  const [lotExpiryDate, setLotExpiryDate] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadGraphAudit = async () => {
    setGraphLoading(true);
    try {
      const audit = await invoke('getGraphAudit');
      setGraphAudit(audit);
    } catch (err: any) {
      setGraphAudit({ graphErrors: [err?.message || 'Teamwork Graph audit failed.'] });
    } finally {
      setGraphLoading(false);
    }
  };

  const refresh = async () => {
    setLoading(true);
    const data: any = await invoke('getGateState');
    setState(data);
    setPartNumber(data?.claim?.partNumber ?? '');
    setSerialNumber(data?.claim?.serialNumber ?? '');
    setSupplierId(data?.claim?.supplierId ?? '');
    setBatchCode(data?.claim?.batchCode ?? '');
    setLotExpiryDate(data?.claim?.lotExpiryDate ?? '');
    setLoading(false);
  };

  useEffect(() => {
    refresh();
    loadGraphAudit();
  }, []);

  const onSave = async () => {
    setBusy(true);
    setStatusMsg(null);
    await invoke('saveClaim', {
      partNumber,
      serialNumber,
      supplierId,
      batchCode,
      lotExpiryDate,
    });
    setStatusMsg('Part claim saved and re-evaluated.');
    await refresh();
    await loadGraphAudit();
    setBusy(false);
  };

  const onSignOff = async () => {
    setBusy(true);
    setStatusMsg(null);
    const res: any = await invoke('signOffClaim');
    if (res?.error) {
      setStatusMsg(res.error);
    } else {
      setStatusMsg('Second-person sign-off recorded and re-evaluated.');
    }
    await refresh();
    await loadGraphAudit();
    setBusy(false);
  };

  const onVerify = async () => {
    const res: any = await invoke('verifyStoredReceipt');
    setVerifyMsg(res.message);
  };

  if (loading || !state) {
    return <Text>Loading PartGate status...</Text>;
  }

  const allowed = state.evaluation?.allowed === true;
  const failures = state.evaluation?.failures ?? [];
  const statusLozenge = allowed ? 'success' : 'removed';
  const graphAppearance = graphAudit?.blockedRepairsCount > 0 ? 'warning' : 'information';
  const sourceLabel =
    graphAudit?.source === 'JIRA_JQL_FALLBACK'
      ? 'Source: Jira JQL Fallback'
      : 'Source: Teamwork Graph Live';

  const graphHead = {
    cells: [
      { key: 'issue', content: 'Issue' },
      { key: 'part', content: 'Part / Serial' },
      { key: 'supplier', content: 'Supplier' },
      { key: 'gate', content: 'Gate' },
    ],
  };

  const graphRows = (graphAudit?.trackedRepairs ?? []).map((r: any) => {
    const rowApp = r.allowed ? 'success' : 'removed';
    return {
      key: r.issueKey,
      cells: [
        { key: 'issue', content: `${r.issueKey} (${r.statusName})` },
        { key: 'part', content: `${r.partNumber} / ${r.serialNumber}` },
        { key: 'supplier', content: r.supplierId },
        {
          key: 'gate',
          content: (
            <Lozenge appearance={rowApp} isBold>
              {r.allowed ? 'PASS' : r.failureCodes.join(', ')}
            </Lozenge>
          ),
        },
      ],
    };
  });

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center">
        <Heading as="h3">PartGate Compliance Status</Heading>
        <Lozenge appearance={statusLozenge} isBold>
          {allowed ? 'READY TO CLOSE' : 'CLOSE BLOCKED'}
        </Lozenge>
      </Inline>

      {statusMsg && (
        <SectionMessage title="Update" appearance="information">
          <Text>{statusMsg}</Text>
        </SectionMessage>
      )}

      {failures.length > 0 && (
        <SectionMessage title="Deterministic Gate Blockers" appearance="error">
          <Stack space="space.100">
            {failures.map((f: any) => (
              <Text key={f.code}>
                [{f.code}] {f.message}
              </Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {state.storedReceipt && (
        <SectionMessage title="Verified SHA-256 Receipt & Witness" appearance="success">
          <Stack space="space.100">
            <Text>Payload SHA-256: {state.storedReceipt.sha256}</Text>
            {state.storedReceipt.sequenceNumber && (
              <Text>
                Ledger Chain #{state.storedReceipt.sequenceNumber} | Chain Hash:{' '}
                {state.storedReceipt.chainHash}
              </Text>
            )}
            <Box>
              <Button appearance="subtle" onClick={onVerify}>
                Re-verify Receipt Hash
              </Button>
            </Box>
            {verifyMsg && <Text>{verifyMsg}</Text>}
          </Stack>
        </SectionMessage>
      )}

      <Stack space="space.100">
        <Label labelFor="pg-part-number">Part Number</Label>
        <Textfield
          id="pg-part-number"
          value={partNumber}
          onChange={(e: any) => setPartNumber(e?.target?.value ?? '')}
        />

        <Label labelFor="pg-serial-number">Serial Number</Label>
        <Textfield
          id="pg-serial-number"
          value={serialNumber}
          onChange={(e: any) => setSerialNumber(e?.target?.value ?? '')}
        />

        <Label labelFor="pg-supplier-id">Supplier ID (e.g., SUP-OEM-01)</Label>
        <Textfield
          id="pg-supplier-id"
          value={supplierId}
          onChange={(e: any) => setSupplierId(e?.target?.value ?? '')}
        />

        <Label labelFor="pg-batch-code">Batch Code</Label>
        <Textfield
          id="pg-batch-code"
          value={batchCode}
          onChange={(e: any) => setBatchCode(e?.target?.value ?? '')}
        />

        <Label labelFor="pg-lot-expiry">Lot Expiry Date (Optional, YYYY-MM-DD)</Label>
        <Textfield
          id="pg-lot-expiry"
          value={lotExpiryDate}
          onChange={(e: any) => setLotExpiryDate(e?.target?.value ?? '')}
        />

        <Inline space="space.100">
          <Button appearance="primary" onClick={onSave} isDisabled={busy}>
            Save Part Claim
          </Button>
          {state.claim && (
            <Button appearance="default" onClick={onSignOff} isDisabled={busy}>
              Sign Off as 2nd-Person Approver
            </Button>
          )}
        </Inline>
      </Stack>

      <SectionMessage
        title="Teamwork Graph Cross-Ticket Audit"
        appearance={graphAppearance}
      >
        <Stack space="space.100">
          {graphLoading && <Text>Scanning Teamwork Graph...</Text>}
          {!graphLoading && graphAudit && (
            <>
              <Inline space="space.100" shouldWrap>
                <Lozenge appearance="inprogress" isBold>
                  {sourceLabel}
                </Lozenge>
                <Badge appearance="default">Scanned: {graphAudit.graphItemsScanned ?? 0}</Badge>
                <Badge appearance="primary">Tracked: {graphAudit.trackedRepairsCount ?? 0}</Badge>
                <Badge appearance={graphAudit.blockedRepairsCount > 0 ? 'removed' : 'added'}>
                  Blocked: {graphAudit.blockedRepairsCount ?? 0}
                </Badge>
              </Inline>
              {graphAudit.duplicateSerialIssues?.length > 0 && (
                <Text>
                  Duplicate serial exposure: {graphAudit.duplicateSerialIssues.join(', ')}
                </Text>
              )}
              {graphAudit.flaggedSupplierIssues?.length > 0 && (
                <Text>
                  Flagged supplier exposure: {graphAudit.flaggedSupplierIssues.join(', ')}
                </Text>
              )}
              <DynamicTable
                head={graphHead}
                rows={graphRows}
                emptyView={<Text>No tracked PartGate repairs found in graph scan.</Text>}
              />
              {graphAudit.graphErrors?.length > 0 && (
                <Text>Graph note: {graphAudit.graphErrors.join(' | ')}</Text>
              )}
            </>
          )}
          <Box>
            <Button appearance="subtle" onClick={loadGraphAudit} isDisabled={graphLoading}>
              Refresh Teamwork Graph Audit
            </Button>
          </Box>
        </Stack>
      </SectionMessage>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
