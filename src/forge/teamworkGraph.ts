import api, { route } from '@forge/api';
import { evaluatePartGate, normalizeCode } from '../core/gate';
import { getGateContext, getPartClaim, getStoredReceipt } from './storage';

export interface GraphWorkItem {
  id: string;
  key: string;
  summary: string;
  webUrl: string;
  statusName: string;
  relations: Array<'REPORTED' | 'ASSIGNED'>;
}

export interface AuditedGraphRepair {
  issueKey: string;
  summary: string;
  statusName: string;
  webUrl: string;
  relations: Array<'REPORTED' | 'ASSIGNED'>;
  partNumber: string;
  serialNumber: string;
  supplierId: string;
  supplierStatus: string;
  allowed: boolean;
  failureCodes: string[];
  receiptHash: string | null;
}

export interface RepairGraphAudit {
  source: 'TEAMWORK_GRAPH' | 'JIRA_JQL_FALLBACK';
  userAri: string;
  graphItemsScanned: number;
  trackedRepairsCount: number;
  blockedRepairsCount: number;
  flaggedSupplierIssues: string[];
  duplicateSerialIssues: string[];
  trackedRepairs: AuditedGraphRepair[];
  graphErrors: string[];
}

export interface TwgEdge {
  node?: {
    __typename?: string;
    id?: string;
    key?: string;
    summary?: string;
    description?: string;
    webUrl?: string;
    status?: { name?: string };
    name?: string;
    displayName?: string;
    url?: string;
    archived?: boolean;
    owner?: { __typename?: string; id?: string } | null;
  };
}

interface TwgPage {
  edges?: TwgEdge[];
  pageInfo?: {
    hasNextPage?: boolean;
    endCursor?: string | null;
  };
}

interface TwgResponse {
  data?: Record<string, TwgPage | null>;
  errors?: Array<{ message?: string }>;
}

const REPORTED_OP = 'partgate_reportedRepairs';
const ASSIGNED_OP = 'partgate_assignedRepairs';
const MAX_PAGES = 4;

const REPORTED_QUERY = `
query ${REPORTED_OP}($userId: ID!, $after: String) {
  atlassianUserReportedJiraWorkItems(userId: $userId, first: 25, after: $after) {
    edges {
      node {
        ... on JiraWorkItem {
          id
          key
          summary
          webUrl
          status {
            name
          }
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}
`;

const ASSIGNED_QUERY = `
query ${ASSIGNED_OP}($userId: ID!, $after: String) {
  atlassianUserAssignedJiraWorkItems(userId: $userId, first: 25, after: $after) {
    edges {
      node {
        ... on JiraWorkItem {
          id
          key
          summary
          webUrl
          status {
            name
          }
        }
      }
    }
    pageInfo {
      hasNextPage
      endCursor
    }
  }
}
`;

export function isNeedsAuthError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: string; message?: string };
  return (
    e.name === 'NEEDS_AUTHENTICATION_ERR' ||
    e.code === 'NEEDS_AUTHENTICATION_ERR' ||
    e.message === 'Authentication Required'
  );
}

async function resolveCurrentAccountId(providedAccountId?: string): Promise<string> {
  if (providedAccountId && providedAccountId.trim().length > 0) {
    return providedAccountId.trim();
  }
  const res = await api.asUser().requestJira(route`/rest/api/3/myself`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Unable to resolve current user accountId (${res.status}).`);
  }
  const me = (await res.json()) as { accountId?: string };
  if (!me.accountId) {
    throw new Error('Jira /myself response did not include accountId.');
  }
  return me.accountId;
}

export async function runPaginatedCuratedQuery(
  query: string,
  operationName: string,
  fieldName: string,
  baseVariables: Record<string, unknown>,
  maxPages: number = MAX_PAGES
): Promise<{ edges: TwgEdge[]; errors: string[] }> {
  const allEdges: TwgEdge[] = [];
  const allErrors: string[] = [];
  let after: string | null = null;

  for (let page = 0; page < maxPages; page++) {
    try {
      const variables: Record<string, unknown> = after
        ? { ...baseVariables, after }
        : { ...baseVariables };

      const response = await api
        .asUser()
        .requestTeamworkGraph(query, variables, operationName);
      const rawText = await response.text();

      let parsed: TwgResponse = {};
      try {
        parsed = JSON.parse(rawText) as TwgResponse;
      } catch {
        allErrors.push(
          `${fieldName}: HTTP ${response.status} non-JSON response: ${rawText.slice(0, 160)}`
        );
        break;
      }

      const errors = (parsed.errors ?? []).map(
        (e) => `${fieldName}: ${e.message ?? 'Unknown GraphQL error'}`
      );
      if (!response.ok && errors.length === 0) {
        errors.push(`${fieldName}: HTTP ${response.status}`);
      }
      allErrors.push(...errors);

      const pageData = parsed.data?.[fieldName];
      const edges = pageData?.edges ?? [];
      allEdges.push(...edges);

      if (pageData?.pageInfo?.hasNextPage && pageData.pageInfo.endCursor) {
        after = pageData.pageInfo.endCursor;
      } else {
        break;
      }
    } catch (err: unknown) {
      if (isNeedsAuthError(err)) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      allErrors.push(`${fieldName}: ${msg}`);
      break;
    }
  }

  return { edges: allEdges, errors: allErrors };
}

async function fetchJqlFallbackItems(): Promise<GraphWorkItem[]> {
  try {
    const res = await api.asUser().requestJira(
      route`/rest/api/3/search/jql?jql=${'reporter = currentUser() OR assignee = currentUser() ORDER BY updated DESC'}&maxResults=50&fields=summary,status`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return [];
    const data = (await res.json()) as {
      issues?: Array<{
        id?: string;
        key?: string;
        fields?: { summary?: string; status?: { name?: string } };
      }>;
    };
    return (data.issues ?? [])
      .filter((i) => Boolean(i.key))
      .map((i) => ({
        id: i.id ?? i.key!,
        key: normalizeCode(i.key!),
        summary: i.fields?.summary ?? '',
        webUrl: '',
        statusName: i.fields?.status?.name ?? 'Unknown',
        relations: ['REPORTED'],
      }));
  } catch {
    return [];
  }
}

export async function auditUserRepairGraph(options?: {
  accountId?: string;
  filterSupplierId?: string;
}): Promise<RepairGraphAudit> {
  const accountId = await resolveCurrentAccountId(options?.accountId);
  const userAri = `ari:cloud:identity::user/${accountId}`;

  const [reportedRes, assignedRes, gateContext] = await Promise.all([
    runPaginatedCuratedQuery(REPORTED_QUERY, REPORTED_OP, 'atlassianUserReportedJiraWorkItems', { userId: userAri }),
    runPaginatedCuratedQuery(ASSIGNED_QUERY, ASSIGNED_OP, 'atlassianUserAssignedJiraWorkItems', { userId: userAri }),
    getGateContext(),
  ]);

  const graphErrors = [...reportedRes.errors, ...assignedRes.errors];
  const itemMap = new Map<string, GraphWorkItem>();

  const ingest = (edges: TwgEdge[], relation: 'REPORTED' | 'ASSIGNED') => {
    for (const edge of edges) {
      const node = edge?.node;
      if (!node?.key) continue;
      const key = normalizeCode(node.key);
      const existing = itemMap.get(key);
      if (existing) {
        if (!existing.relations.includes(relation)) {
          existing.relations.push(relation);
        }
      } else {
        itemMap.set(key, {
          id: node.id ?? key,
          key,
          summary: node.summary ?? '',
          webUrl: node.webUrl ?? '',
          statusName: node.status?.name ?? 'Unknown',
          relations: [relation],
        });
      }
    }
  };

  ingest(reportedRes.edges, 'REPORTED');
  ingest(assignedRes.edges, 'ASSIGNED');

  let source: 'TEAMWORK_GRAPH' | 'JIRA_JQL_FALLBACK' = 'TEAMWORK_GRAPH';
  if (itemMap.size === 0 && graphErrors.length > 0) {
    const fallbackItems = await fetchJqlFallbackItems();
    if (fallbackItems.length > 0) {
      source = 'JIRA_JQL_FALLBACK';
      for (const item of fallbackItems) {
        itemMap.set(item.key, item);
      }
    }
  }

  const filterSupplier = options?.filterSupplierId
    ? normalizeCode(options.filterSupplierId)
    : null;

  const trackedRepairs: AuditedGraphRepair[] = [];
  const flaggedSupplierIssues: string[] = [];
  const duplicateSerialIssues: string[] = [];
  const now = new Date().toISOString();
  const items = Array.from(itemMap.values());
  const lookups = await Promise.all(
    items.map((item) => Promise.all([getPartClaim(item.key), getStoredReceipt(item.key)]))
  );

  items.forEach((item, idx) => {
    const [claim, storedReceipt] = lookups[idx];
    if (!claim) return;

    const normalizedSupplier = normalizeCode(claim.supplierId);
    if (filterSupplier && normalizedSupplier !== filterSupplier) {
      return;
    }

    const evaluation = evaluatePartGate({ ...claim, evaluatedAt: now }, gateContext);
    const supplier = gateContext.suppliers[normalizedSupplier];
    const failureCodes = evaluation.failures.map((f) => f.code);

    if (failureCodes.includes('FLAGGED_SUPPLIER')) {
      flaggedSupplierIssues.push(item.key);
    }
    if (failureCodes.includes('DUPLICATE_SERIAL')) {
      duplicateSerialIssues.push(item.key);
    }

    trackedRepairs.push({
      issueKey: item.key,
      summary: item.summary,
      statusName: item.statusName,
      webUrl: item.webUrl,
      relations: item.relations,
      partNumber: normalizeCode(claim.partNumber),
      serialNumber: normalizeCode(claim.serialNumber),
      supplierId: normalizedSupplier,
      supplierStatus: supplier?.status ?? 'UNKNOWN',
      allowed: evaluation.allowed,
      failureCodes,
      receiptHash: storedReceipt?.sha256 ?? null,
    });
  });

  return {
    source,
    userAri,
    graphItemsScanned: itemMap.size,
    trackedRepairsCount: trackedRepairs.length,
    blockedRepairsCount: trackedRepairs.filter((r) => !r.allowed).length,
    flaggedSupplierIssues,
    duplicateSerialIssues,
    trackedRepairs,
    graphErrors,
  };
}
