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

const App = () => {
  const [summary, setSummary] = useState<any>(null);
  const [projectKey, setProjectKey] = useState('REP');
  const [seedResult, setSeedResult] = useState<any>(null);
  const [seeding, setSeeding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = async () => {
    const data = await invoke('getAdminSummary');
    setSummary(data);
  };

  useEffect(() => {
    loadSummary();
  }, []);

  const onSeed = async () => {
    setSeeding(true);
    setError(null);
    setSeedResult(null);
    try {
      const res = await invoke('seedDemo', { projectKey });
      setSeedResult(res);
      await loadSummary();
    } catch (e: any) {
      setError(e?.message || 'Failed to invoke seedDemo.');
    } finally {
      setSeeding(false);
    }
  };

  return (
    <Stack space="space.300">
      <Heading as="h2">PartGate Admin & One-Click Demo Seeder</Heading>
      <Text>
        Seed the approved/flagged supplier directory, arm the duplicate-serial ledger (SN-USED-001),
        and create 4 live demo repair tickets in your target Company-managed Jira project.
      </Text>

      {summary && (
        <Box>
          <Text>
            Suppliers registered: <Badge>{summary.supplierCount}</Badge> | Verified serials in ledger:{' '}
            <Badge>{summary.ledgerCount}</Badge>
          </Text>
        </Box>
      )}

      <Stack space="space.100">
        <Label labelFor="pg-project-key">
          Jira Project Key (required to create demo tickets — e.g., REP)
        </Label>
        <Textfield
          id="pg-project-key"
          placeholder="REP"
          value={projectKey}
          onChange={(e: any) => setProjectKey(e?.target?.value ?? '')}
        />
        <Box>
          <Button appearance="primary" onClick={onSeed} isDisabled={seeding}>
            {seeding ? 'Seeding Demo Data...' : 'Seed PartGate Demo Data'}
          </Button>
        </Box>
      </Stack>

      {error && (
        <SectionMessage title="Invocation Error" appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}

      {seedResult?.errors?.length > 0 && (
        <SectionMessage title="Ticket Creation Errors" appearance="error">
          <Stack space="space.100">
            {seedResult.errors.map((errMsg: string, idx: number) => (
              <Text key={idx}>{errMsg}</Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {seedResult && (
        <SectionMessage
          title={seedResult.seeded ? 'Demo Data & Tickets Seeded' : 'Partial Seed (See Errors Above)'}
          appearance={seedResult.seeded ? 'success' : 'warning'}
        >
          <Stack space="space.100">
            <Text>Project key received: {seedResult.projectKey || '(empty)'}</Text>
            <Text>Suppliers loaded: {seedResult.supplierCount}</Text>
            <Text>Baseline locked serial: {seedResult.baselineSerial}</Text>
            <Text>Demo tickets created: {seedResult.createdIssues?.length ?? 0}</Text>
            {seedResult.createdIssues?.map((item: any) => (
              <Text key={item.key}>
                {item.key} — {item.scenario}
              </Text>
            ))}
          </Stack>
        </SectionMessage>
      )}

      {seedResult?.logs?.length > 0 && (
        <SectionMessage title="Seeder Diagnostics Log" appearance="information">
          <Stack space="space.050">
            {seedResult.logs.map((line: string, idx: number) => (
              <Text key={idx}>{line}</Text>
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
