import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
  Box,
  Button,
  CodeBlock,
  DatePicker,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  Textfield,
  User,
  Link,
} from '@forge/react';
import { invoke, rovo } from '@forge/bridge';

const AGENT = { type: 'forge' as const, agentKey: 'partgate-investigator', agentName: 'PartGate Investigator' };

/** Synthetic demo accounts are not real Atlassian users, so render them as text. */
const Person = ({ accountId }: { accountId?: string }) => {
  if (!accountId) return <Text>Not recorded</Text>;
  if (accountId.startsWith('demo-')) return <Text>{accountId} (synthetic demo account)</Text>;
  return <User accountId={accountId} />;
};

const App = () => {
  const [state, setState] = useState<any>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [graphAudit, setGraphAudit] = useState<any>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [partNumber, setPartNumber] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [batchCode, setBatchCode] = useState('');
  const [lotExpiryDate, setLotExpiryDate] = useState('');
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning' | 'error'; title: string; lines: string[] } | null>(null);
  const [verifyMsg, setVerifyMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingDraft, setEditingDraft] = useState(false);
  const [repairContext, setRepairContext] = useState<any>(null);
  const [contextLoading, setContextLoading] = useState(false);
  const [rovoEnabled, setRovoEnabled] = useState(false);
  const [proof, setProof] = useState<any>(null);

  const loadRepairContext = async () => {
    setContextLoading(true);
    try {
      const res: any = await invoke('getRepairContext');
      setRepairContext(res?.error ? { approvers: [], goals: [], errors: [res.error] } : res);
    } catch (err: any) {
      setRepairContext({ approvers: [], goals: [], errors: [err?.message || 'Teamwork Graph lookup failed.'] });
    } finally {
      setContextLoading(false);
    }
  };

  const askInvestigator = async (prompt: string) => {
    try {
      await rovo.open({ ...AGENT, prompt });
    } catch (err: any) {
      setNotice({ tone: 'error', title: 'Could not open Rovo', lines: [err?.message || String(err)] });
    }
  };

  const loadGraphAudit = async () => {
    setGraphLoading(true);
    try {
      const audit: any = await invoke('getGraphAudit');
      setGraphAudit(audit?.error ? { graphErrors: [audit.error] } : audit);
    } catch (err: any) {
      setGraphAudit({ graphErrors: [err?.message || 'Teamwork Graph audit failed.'] });
    } finally {
      setGraphLoading(false);
    }
  };

  const refresh = async () => {
    try {
      const data: any = await invoke('getGateState');
      if (data?.error) {
        setLoadError(data.error);
        return;
      }
      setLoadError(null);
      setState(data);
      setPartNumber(data?.claim?.partNumber ?? '');
      setSerialNumber(data?.claim?.serialNumber ?? '');
      setSupplierId(data?.claim?.supplierId ?? '');
      setBatchCode(data?.claim?.batchCode && data.claim.batchCode !== 'N/A' ? data.claim.batchCode : '');
      setLotExpiryDate(data?.claim?.lotExpiryDate ?? '');
    } catch (err: any) {
      setLoadError(err?.message || 'Could not load PartGate status.');
    }
  };

  useEffect(() => {
    refresh();
    loadGraphAudit();
    loadRepairContext();
    rovo
      .isEnabled()
      .then((enabled) => setRovoEnabled(enabled === true))
      .catch(() => setRovoEnabled(false));
  }, []);

  const runAction = async (fn: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
    } catch (err: any) {
      setNotice({ tone: 'error', title: 'Something went wrong', lines: [err?.message || String(err)] });
    } finally {
      setBusy(false);
    }
  };

  const onSave = () =>
    runAction(async () => {
      const fields = { partNumber, serialNumber, supplierId, batchCode, lotExpiryDate };
      // When editing an AI draft, saving confirms that draft (and clears it) through the same save path.
      const res: any = await invoke(editingDraft ? 'confirmDraft' : 'saveClaim', fields);
      if (res?.errors?.length) {
        setNotice({ tone: 'error', title: 'Fix these fields', lines: res.errors });
        return;
      }
      if (res?.error) {
        setNotice({ tone: 'error', title: 'Not saved', lines: [res.error] });
        return;
      }
      setEditingDraft(false);
      setNotice(
        res?.approvalCleared
          ? {
              tone: 'warning',
              title: 'Saved. Previous sign-off cleared',
              lines: ['The part details changed, so a second person must inspect and sign off again.'],
            }
          : { tone: 'success', title: 'Part claim saved', lines: ['The gate was re-evaluated.'] }
      );
      await refresh();
    });

  const onConfirmDraft = () =>
    runAction(async () => {
      const res: any = await invoke('confirmDraft', {});
      if (res?.errors?.length) {
        setNotice({
          tone: 'error',
          title: 'The draft needs a correction before it can be saved',
          lines: [...res.errors, 'Click "Edit before saving" to fix it.'],
        });
        return;
      }
      if (res?.error) {
        setNotice({ tone: 'error', title: 'Draft not saved', lines: [res.error] });
        return;
      }
      setNotice(
        res?.approvalCleared
          ? {
              tone: 'warning',
              title: 'Draft confirmed. Previous sign-off cleared',
              lines: ['The confirmed details differ from what was signed, so a second person must sign off again.'],
            }
          : { tone: 'success', title: 'Draft confirmed and saved as the part claim', lines: ['The gate was re-evaluated.'] }
      );
      await refresh();
    });

  const onEditDraft = () => {
    const d = state?.draft;
    if (!d) return;
    setPartNumber(d.partNumber ?? '');
    setSerialNumber(d.serialNumber ?? '');
    setSupplierId(d.supplierId ?? state?.claim?.supplierId ?? '');
    setBatchCode(d.batchCode ?? '');
    setLotExpiryDate(d.lotExpiryDate ?? '');
    setEditingDraft(true);
    setNotice({
      tone: 'warning',
      title: 'Draft copied into the form below',
      lines: ['Check every value against the physical part, correct anything wrong, then click "Save corrected claim".'],
    });
  };

  const onDiscardDraft = () =>
    runAction(async () => {
      const res: any = await invoke('discardDraft');
      if (res?.error) {
        setNotice({ tone: 'error', title: 'Draft not discarded', lines: [res.error] });
        return;
      }
      setEditingDraft(false);
      setNotice({ tone: 'success', title: 'Draft discarded', lines: ['The logged claim and any sign-off are unchanged.'] });
      await refresh();
    });

  const onSignOff = () =>
    runAction(async () => {
      const res: any = await invoke('signOffClaim', { reviewedClaim: state?.claim });
      if (res?.error) {
        setNotice({ tone: 'error', title: 'Sign-off refused', lines: [res.error] });
      } else {
        setNotice({
          tone: 'success',
          title: 'Second-person sign-off recorded',
          lines: ['Your approval is bound to these exact part details. Any later edit clears it.'],
        });
      }
      await refresh();
    });

  const onVerify = () =>
    runAction(async () => {
      const res: any = await invoke('verifyStoredReceipt');
      setVerifyMsg(res?.error ?? res?.message ?? null);
    });

  const onExportProof = () =>
    runAction(async () => {
      const res: any = await invoke('exportReceiptProof');
      if (res?.error) {
        setNotice({ tone: 'error', title: 'No proof available', lines: [res.error] });
        return;
      }
      setProof(res);
    });

  const onRequestSignOff = (accountId: string) =>
    runAction(async () => {
      const res: any = await invoke('requestSignOff', { accountId });
      setNotice(
        res?.error
          ? { tone: 'error', title: 'Request not sent', lines: [res.error] }
          : { tone: 'success', title: 'Sign-off requested', lines: ['They were @mentioned in a comment on this ticket.'] }
      );
    });

  if (loadError) {
    return (
      <SectionMessage title="PartGate could not load" appearance="error">
        <Stack space="space.100">
          <Text>{loadError}</Text>
          <Box>
            <Button onClick={refresh}>Retry</Button>
          </Box>
        </Stack>
      </SectionMessage>
    );
  }

  if (!state) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="medium" label="Loading" />
        <Text>Loading PartGate status...</Text>
      </Inline>
    );
  }

  const claim = state.claim;
  const allowed = state.evaluation?.allowed === true;
  const failures: any[] = state.evaluation?.failures ?? [];
  const { canEdit, canSignOff, signOffBlockedReason } = state.permissions ?? {};
  const receipt = state.storedReceipt;

  const graphRows = (graphAudit?.trackedRepairs ?? []).map((r: any) => ({
    key: r.issueKey,
    cells: [
      { key: 'issue', content: `${r.issueKey} (${r.statusName})` },
      { key: 'part', content: `${r.partNumber} / ${r.serialNumber}` },
      { key: 'supplier', content: r.supplierId },
      {
        key: 'gate',
        content: (
          <Lozenge appearance={r.allowed ? 'success' : 'removed'} isBold>
            {r.allowed ? 'PASS' : r.failureCodes.join(', ')}
          </Lozenge>
        ),
      },
    ],
  }));

  return (
    <Stack space="space.200">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Heading as="h3">PartGate compliance status</Heading>
        {state.recallTicket && !claim ? (
          <Lozenge appearance="inprogress" isBold>
            RECALL TICKET (NO PART CLAIM NEEDED)
          </Lozenge>
        ) : (
          <Lozenge appearance={allowed ? 'success' : 'removed'} isBold>
            {allowed ? 'READY TO CLOSE' : 'CLOSE BLOCKED'}
          </Lozenge>
        )}
        {rovoEnabled && (
          <Button
            appearance="subtle"
            onClick={() =>
              askInvestigator(
                `Is ${state.issueKey} ready to close? Check the gate, explain each blocker and the human action it needs, and use the repair context to suggest who could sign off.`
              )
            }
          >
            Ask PartGate Investigator
          </Button>
        )}
        {rovoEnabled && canEdit && (
          <Button
            appearance="subtle"
            onClick={() =>
              askInvestigator(
                `I'm going to upload a photo of the replacement part's label or nameplate for ${state.issueKey}. Read the part number, serial number, and supplier (plus batch and lot expiry if visible), tell me exactly what you read, and stage it as a draft claim on ${state.issueKey} for me to confirm in the PartGate panel.`
              )
            }
          >
            Read a part photo with Rovo
          </Button>
        )}
        <Button appearance="subtle" onClick={refresh} isDisabled={busy}>
          Refresh
        </Button>
      </Inline>

      {state.recallTicket && (
        <SectionMessage title="Recall remediation ticket" appearance="information">
          <Text>
            Created by Fleet Command for {state.recallTicket.targetType} {state.recallTicket.targetValue} from{' '}
            {state.recallTicket.sourceIssueKey}. It can close without a part claim unless a replacement part is logged.
          </Text>
        </SectionMessage>
      )}

      {notice && (
        <SectionMessage title={notice.title} appearance={notice.tone}>
          <Stack space="space.050">
            {notice.lines.map((line, idx) => (
              <Text key={String(idx)}>{line}</Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {!claim && !state.recallTicket && (
        <SectionMessage title="No part claim logged" appearance="warning">
          <Text>
            This repair cannot close until the replacement part is logged below and a second person signs off.
          </Text>
        </SectionMessage>
      )}

      {state.draft && (
        <SectionMessage title="Suggested part details from Rovo (not saved)" appearance="discovery">
          <Stack space="space.100">
            <Text>
              {state.draft.source === 'ROVO_CHAT_PHOTO' ? 'Read from a photo in Rovo chat' : 'Suggested in Rovo chat'}
              {state.draft.sourceNote ? ` (${state.draft.sourceNote})` : ''} on{' '}
              {String(state.draft.suggestedAt).replace('T', ' ').slice(0, 16)} UTC. The gate ignores this until you
              confirm it.
            </Text>
            <Text>Part number: {state.draft.partNumber}</Text>
            <Text>Serial number: {state.draft.serialNumber}</Text>
            <Text>Supplier: {state.draft.supplierId ?? 'not visible, add it before saving'}</Text>
            {state.draft.batchCode && <Text>Batch: {state.draft.batchCode}</Text>}
            {state.draft.lotExpiryDate && <Text>Lot expiry: {state.draft.lotExpiryDate}</Text>}
            {claim?.approverAccountId && (
              <Text>
                This ticket has a sign-off. If you confirm details that differ from the logged claim, a second person must
                sign off again.
              </Text>
            )}
            {canEdit ? (
              <Inline space="space.100" shouldWrap>
                <Button appearance="primary" onClick={onConfirmDraft} isDisabled={busy || !state.draft.supplierId}>
                  Confirm and save claim
                </Button>
                <Button appearance="default" onClick={onEditDraft} isDisabled={busy}>
                  Edit before saving
                </Button>
                <Button appearance="subtle" onClick={onDiscardDraft} isDisabled={busy}>
                  Discard draft
                </Button>
              </Inline>
            ) : (
              <Text>You need Edit Issues permission to confirm or discard this draft.</Text>
            )}
          </Stack>
        </SectionMessage>
      )}

      {failures.length > 0 && (
        <SectionMessage title="Blockers" appearance="error">
          <Stack space="space.100">
            {failures.map((f: any, idx: number) => (
              <Text key={`${f.code}-${idx}`}>
                [{f.code}] {f.message}
              </Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {claim && (
        <Stack space="space.100">
          <Heading as="h4">Four-eyes record</Heading>
          <Inline space="space.200" shouldWrap alignBlock="center">
            <Text>Installer of record:</Text>
            <Person accountId={claim.installerAccountId} />
          </Inline>
          <Inline space="space.200" shouldWrap alignBlock="center">
            <Text>Second-person approver:</Text>
            <Person accountId={claim.approverAccountId} />
            {claim.approverAccountId && (
              <Lozenge appearance={state.approvalCurrent ? 'success' : 'removed'}>
                {state.approvalCurrent ? 'BOUND TO CURRENT DETAILS' : 'STALE'}
              </Lozenge>
            )}
          </Inline>
          {claim.approvedAt && (
            <Text>
              Signed {claim.approvedAt.replace('T', ' ').slice(0, 16)} UTC via {claim.approvalBasis ?? 'unknown basis'}
            </Text>
          )}
          {state.legacyApproval && (
            <Text>
              This sign-off was recorded by an older PartGate version, before sign-offs were bound to the exact part
              details, so it shows as STALE. A second person (not the installer) needs to inspect the part and sign off
              again.
            </Text>
          )}
          {state.approverGroupName && <Text>Approvers must belong to: {state.approverGroupName}</Text>}
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Button appearance="primary" onClick={onSignOff} isDisabled={busy || !canSignOff}>
              Sign off as second person
            </Button>
            {!canSignOff && signOffBlockedReason && <Text>{signOffBlockedReason}</Text>}
          </Inline>
        </Stack>
      )}

      {receipt && (
        <SectionMessage title="Verified SHA-256 receipt" appearance="success">
          <Stack space="space.100">
            <Text>Payload SHA-256: {receipt.sha256}</Text>
            {receipt.sequenceNumber && (
              <Text>
                Chain #{receipt.sequenceNumber} | Chain hash: {receipt.chainHash}
              </Text>
            )}
            <Inline space="space.100" shouldWrap>
              <Button appearance="subtle" onClick={onVerify} isDisabled={busy}>
                Re-verify receipt hash
              </Button>
              <Button appearance="subtle" onClick={onExportProof} isDisabled={busy}>
                Export proof for an auditor
              </Button>
            </Inline>
            {verifyMsg && <Text>{verifyMsg}</Text>}
            {proof && (
              <Stack space="space.100">
                <Text>
                  {proof.verification?.valid ? 'Proof verified.' : 'Proof failed verification.'} Save the JSON as
                  proof.json and the recipient runs: node scripts/verify-pack.mjs proof.json --public-key shop.pem (copy
                  shop.pem, the site Ed25519 public key, from PartGate Admin & Demo)
                </Text>
                <CodeBlock language="json" text={proof.json} showLineNumbers={false} />
              </Stack>
            )}
          </Stack>
        </SectionMessage>
      )}

      <Stack space="space.100">
        <Heading as="h4">Replacement part</Heading>
        {!canEdit && <Text>You need Edit Issues permission to change the part details.</Text>}
        <Label labelFor="pg-part-number">Part number</Label>
        <Textfield
          id="pg-part-number"
          value={partNumber}
          isDisabled={!canEdit}
          onChange={(e: any) => setPartNumber(e?.target?.value ?? '')}
        />
        <Label labelFor="pg-serial-number">Serial number</Label>
        <Textfield
          id="pg-serial-number"
          value={serialNumber}
          isDisabled={!canEdit}
          onChange={(e: any) => setSerialNumber(e?.target?.value ?? '')}
        />
        <Label labelFor="pg-supplier-id">Supplier ID</Label>
        <Textfield
          id="pg-supplier-id"
          value={supplierId}
          placeholder={(state.suppliers ?? [])
            .filter((s: any) => s.status === 'APPROVED')
            .map((s: any) => s.supplierId)
            .slice(0, 3)
            .join(', ')}
          isDisabled={!canEdit}
          onChange={(e: any) => setSupplierId(e?.target?.value ?? '')}
        />
        <Label labelFor="pg-batch-code">Batch code (optional)</Label>
        <Textfield
          id="pg-batch-code"
          value={batchCode}
          isDisabled={!canEdit}
          onChange={(e: any) => setBatchCode(e?.target?.value ?? '')}
        />
        <Label labelFor="pg-lot-expiry">Lot expiry date (optional)</Label>
        <DatePicker
          id="pg-lot-expiry"
          value={lotExpiryDate}
          dateFormat="YYYY-MM-DD"
          placeholder="YYYY-MM-DD"
          isDisabled={!canEdit}
          onChange={(value: string) => setLotExpiryDate(value ?? '')}
        />
        <Inline space="space.100">
          <Button appearance="default" onClick={onSave} isDisabled={busy || !canEdit}>
            {editingDraft ? 'Save corrected claim' : claim ? 'Save changes' : 'Log part claim'}
          </Button>
          {editingDraft && (
            <Button
              appearance="subtle"
              isDisabled={busy}
              onClick={async () => {
                setEditingDraft(false);
                setNotice(null);
                await refresh();
              }}
            >
              Stop editing
            </Button>
          )}
        </Inline>
        {claim?.approverAccountId && canEdit && (
          <Text>Saving changed details clears the current sign-off.</Text>
        )}
      </Stack>

      <SectionMessage
        title="Connected context from Teamwork Graph"
        appearance={!allowed && repairContext?.goals?.length > 0 ? 'warning' : 'information'}
      >
        <Stack space="space.150">
          {contextLoading && (
            <Inline space="space.100" alignBlock="center">
              <Spinner size="small" label="Loading" />
              <Text>Reading teams and goals linked to this repair...</Text>
            </Inline>
          )}
          {!contextLoading && repairContext && (
            <>
              <Stack space="space.100">
                <Heading as="h5">Goals linked to this repair</Heading>
                {repairContext.goals?.length > 0 ? (
                  repairContext.goals.map((g: any) => (
                    <Inline key={g.id} space="space.100" alignBlock="center" shouldWrap>
                      {!allowed && (
                        <Lozenge appearance="removed" isBold>
                          AT RISK
                        </Lozenge>
                      )}
                      {g.url ? <Link href={g.url} openNewTab>{`${g.key ? `${g.key}: ` : ''}${g.name}`}</Link> : <Text>{g.name}</Text>}
                    </Inline>
                  ))
                ) : (
                  <Text>No goals are linked to this work item.</Text>
                )}
              </Stack>
              <Stack space="space.100">
                <Heading as="h5">Who could sign off</Heading>
                <Text>
                  Members of the {repairContext.teamCount ?? 0} team(s) linked to this project, excluding the installer and
                  you.
                </Text>
                {repairContext.approvers?.length > 0 ? (
                  repairContext.approvers.map((a: any) => (
                    <Inline key={a.accountId} space="space.150" alignBlock="center" shouldWrap>
                      <User accountId={a.accountId} />
                      <Text>{a.teamName}</Text>
                      {claim && !state.approvalCurrent && (
                        <Button appearance="subtle" isDisabled={busy} onClick={() => onRequestSignOff(a.accountId)}>
                          Ask to inspect
                        </Button>
                      )}
                    </Inline>
                  ))
                ) : (
                  <Text>No candidates found. Link an Atlassian team to this project to get suggestions.</Text>
                )}
              </Stack>
              {repairContext.errors?.length > 0 && <Text>Graph note: {repairContext.errors.join(' | ')}</Text>}
            </>
          )}
        </Stack>
      </SectionMessage>

      <SectionMessage
        title="Teamwork Graph: your other repairs"
        appearance={graphAudit?.blockedRepairsCount > 0 ? 'warning' : 'information'}
      >
        <Stack space="space.100">
          {graphLoading && (
            <Inline space="space.100" alignBlock="center">
              <Spinner size="small" label="Scanning" />
              <Text>Scanning Teamwork Graph...</Text>
            </Inline>
          )}
          {!graphLoading && graphAudit && (
            <>
              <Inline space="space.100" shouldWrap>
                <Lozenge appearance="inprogress" isBold>
                  {graphAudit.source === 'JIRA_JQL_FALLBACK' ? 'Source: Jira JQL fallback' : 'Source: Teamwork Graph'}
                </Lozenge>
                <Badge appearance="default">Scanned: {graphAudit.graphItemsScanned ?? 0}</Badge>
                <Badge appearance="primary">Tracked: {graphAudit.trackedRepairsCount ?? 0}</Badge>
                <Badge appearance={graphAudit.blockedRepairsCount > 0 ? 'removed' : 'added'}>
                  Blocked: {graphAudit.blockedRepairsCount ?? 0}
                </Badge>
              </Inline>
              {graphAudit.duplicateSerialIssues?.length > 0 && (
                <Text>Duplicate serial exposure: {graphAudit.duplicateSerialIssues.join(', ')}</Text>
              )}
              {graphAudit.flaggedSupplierIssues?.length > 0 && (
                <Text>Flagged supplier exposure: {graphAudit.flaggedSupplierIssues.join(', ')}</Text>
              )}
              <DynamicTable
                head={{
                  cells: [
                    { key: 'issue', content: 'Issue' },
                    { key: 'part', content: 'Part / Serial' },
                    { key: 'supplier', content: 'Supplier' },
                    { key: 'gate', content: 'Gate' },
                  ],
                }}
                rows={graphRows}
                emptyView={<Text>No PartGate repairs among the work items you reported or are assigned.</Text>}
              />
              {graphAudit.graphErrors?.length > 0 && <Text>Graph note: {graphAudit.graphErrors.join(' | ')}</Text>}
            </>
          )}
          <Box>
            <Button appearance="subtle" onClick={loadGraphAudit} isDisabled={graphLoading}>
              Refresh graph audit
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
