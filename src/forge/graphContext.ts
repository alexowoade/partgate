import api, { route } from '@forge/api';
import { normalizeCode } from '../core/gate';
import { extractClaimFromText } from '../core/parser';
import { runPaginatedCuratedQuery, type TwgEdge } from './teamworkGraph';

/*
 * Teamwork Graph "connected context" for repairs. Only documented curated queries are used:
 *   atlassianTeamsBySpace + atlassianTeamMembers  -> who could act as second-person approver
 *   jiraWorkItemGoals                              -> which company goals a blocked repair or recall puts at risk
 *   jiraSpaceWorkItems                             -> repairs in a project that mention parts but have no PartGate claim
 * Every call runs as the user, so results are permission-filtered by Teamwork Graph itself.
 * A missing scope returns empty results rather than an error, so callers present "none found" neutrally.
 */

const MAX_TEAMS = 3;
const MAX_SUGGESTED_APPROVERS = 8;
const COVERAGE_PAGES = 4;

export interface GraphRef {
  cloudId: string;
  projectId?: string;
  issueId?: string;
}

export interface SuggestedApprover {
  accountId: string;
  teamName: string;
}

export interface LinkedGoal {
  id: string;
  key: string;
  name: string;
  url: string;
  ownerAccountId?: string;
}

export interface CoverageGap {
  issueKey: string;
  summary: string;
  statusName: string;
  matchedFields: string[];
  serialNumber?: string;
  supplierId?: string;
  batchCode?: string;
}

/** Resolves the site's cloud ID from any Forge invocation context. */
export function cloudIdFromContext(context: unknown): string | undefined {
  const ctx = context as { cloudId?: string; installContext?: string } | undefined;
  if (ctx?.cloudId) return ctx.cloudId;
  const match = /site\/([0-9a-f-]{36})/i.exec(ctx?.installContext ?? '');
  return match?.[1];
}

export const projectAri = (cloudId: string, projectId: string) => `ari:cloud:jira:${cloudId}:project/${projectId}`;
export const issueAri = (cloudId: string, issueId: string) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

export function accountIdFromUserAri(ari: string | undefined): string | null {
  const match = /^ari:cloud:identity::user\/(.+)$/.exec(ari ?? '');
  return match ? match[1] : null;
}

/** Looks up an issue's numeric ID and project ID (needed to build ARIs) as the user. */
export async function fetchIssueRef(
  issueKey: string
): Promise<{ issueId: string; projectId: string; summary: string } | null> {
  const res = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${issueKey}?fields=project,summary`, {
      headers: { Accept: 'application/json' },
    });
  if (!res.ok) return null;
  const data = (await res.json()) as { id?: string; fields?: { project?: { id?: string }; summary?: string } };
  if (!data.id || !data.fields?.project?.id) return null;
  return { issueId: data.id, projectId: data.fields.project.id, summary: data.fields.summary ?? '' };
}

const teamsQuery = (withName: boolean) => `
query partgate_projectTeams($spaceAri: ID!, $after: String) {
  atlassianTeamsBySpace(spaceAri: $spaceAri, first: 25, after: $after) {
    edges { node { __typename ... on AtlassianTeam { id${withName ? ' displayName' : ''} } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const TEAM_MEMBERS_QUERY = `
query partgate_teamMembers($teamAri: ID!, $after: String) {
  atlassianTeamMembers(teamAri: $teamAri, first: 25, after: $after) {
    edges { node { __typename ... on AtlassianUser { id } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const workItemGoalsQuery = (withOwner: boolean) => `
query partgate_workItemGoals($id: ID!, $after: String) {
  jiraWorkItemGoals(id: $id, first: 25, after: $after) {
    edges { node { __typename ... on AtlassianGoal { id key name url archived${
      withOwner ? ' owner { __typename ... on AtlassianUser { id } }' : ''
    } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const SPACE_WORK_ITEMS_QUERY = `
query partgate_spaceWorkItems($spaceAri: ID!, $after: String) {
  jiraSpaceWorkItems(spaceAri: $spaceAri, first: 25, after: $after) {
    edges { node { __typename ... on JiraWorkItem { id key summary description status { name } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

const isUnknownFieldError = (errors: string[]) =>
  errors.some((e) => /cannot query field|unknown field|unknown type|displayName|owner/i.test(e));

/**
 * People in the Atlassian teams linked to this project, excluding the installer.
 * These are the natural candidates for an independent second-person inspection.
 */
export async function getSuggestedApprovers(options: {
  cloudId: string;
  projectId: string;
  excludeAccountIds: string[];
}): Promise<{ approvers: SuggestedApprover[]; teamCount: number; errors: string[] }> {
  const spaceAri = projectAri(options.cloudId, options.projectId);

  // Team display-name fields are not documented, so ask for one and fall back to IDs only.
  let teams = await runPaginatedCuratedQuery(teamsQuery(true), 'partgate_projectTeams', 'atlassianTeamsBySpace', { spaceAri }, 1);
  if (isUnknownFieldError(teams.errors)) {
    teams = await runPaginatedCuratedQuery(teamsQuery(false), 'partgate_projectTeams', 'atlassianTeamsBySpace', { spaceAri }, 1);
  }

  const teamNodes = teams.edges
    .map((e) => e.node)
    .filter((n): n is NonNullable<TwgEdge['node']> => Boolean(n?.id))
    .slice(0, MAX_TEAMS);

  const exclude = new Set(options.excludeAccountIds.filter(Boolean));
  const seen = new Set<string>();
  const approvers: SuggestedApprover[] = [];
  const errors = [...teams.errors];

  const memberResults = await Promise.all(
    teamNodes.map((team) =>
      runPaginatedCuratedQuery(TEAM_MEMBERS_QUERY, 'partgate_teamMembers', 'atlassianTeamMembers', { teamAri: team.id }, 1)
    )
  );

  memberResults.forEach((members, idx) => {
    errors.push(...members.errors);
    const teamName = teamNodes[idx].displayName || teamNodes[idx].name || 'Project team';
    for (const edge of members.edges) {
      const accountId = accountIdFromUserAri(edge.node?.id);
      if (!accountId || exclude.has(accountId) || seen.has(accountId)) continue;
      seen.add(accountId);
      approvers.push({ accountId, teamName });
    }
  });

  return { approvers: approvers.slice(0, MAX_SUGGESTED_APPROVERS), teamCount: teamNodes.length, errors };
}

/** Goals linked to a Jira work item, excluding archived ones. Owners are included when the schema allows. */
export async function getLinkedGoals(options: {
  cloudId: string;
  issueId: string;
}): Promise<{ goals: LinkedGoal[]; errors: string[] }> {
  const variables = { id: issueAri(options.cloudId, options.issueId) };
  // The owner field's GraphQL shape is not documented; ask for it and fall back without it.
  let res = await runPaginatedCuratedQuery(workItemGoalsQuery(true), 'partgate_workItemGoals', 'jiraWorkItemGoals', variables, 1);
  if (isUnknownFieldError(res.errors)) {
    res = await runPaginatedCuratedQuery(workItemGoalsQuery(false), 'partgate_workItemGoals', 'jiraWorkItemGoals', variables, 1);
  }
  const goals = res.edges
    .map((e) => e.node)
    .filter((n) => n?.id && !n.archived)
    .map((n) => {
      const ownerAccountId = accountIdFromUserAri(n!.owner?.id);
      return {
        id: n!.id!,
        key: n!.key ?? '',
        name: n!.name ?? n!.key ?? 'Untitled goal',
        url: n!.url ?? '',
        ...(ownerAccountId ? { ownerAccountId } : {}),
      };
    });
  return { goals, errors: res.errors };
}

/** Goals put at risk by a set of repairs (for example, a recall blast radius). */
export async function getGoalsAtRisk(options: {
  cloudId: string;
  issueKeys: string[];
  limit?: number;
}): Promise<{ goals: Array<LinkedGoal & { issueKeys: string[] }>; scanned: number; errors: string[] }> {
  const keys = options.issueKeys.slice(0, options.limit ?? 10);
  const byGoal = new Map<string, LinkedGoal & { issueKeys: string[] }>();
  const errors: string[] = [];

  await Promise.all(
    keys.map(async (issueKey) => {
      const ref = await fetchIssueRef(issueKey);
      if (!ref) return;
      const { goals, errors: goalErrors } = await getLinkedGoals({ cloudId: options.cloudId, issueId: ref.issueId });
      errors.push(...goalErrors);
      for (const goal of goals) {
        const entry = byGoal.get(goal.id) ?? { ...goal, issueKeys: [] };
        entry.issueKeys.push(issueKey);
        byGoal.set(goal.id, entry);
      }
    })
  );

  return { goals: Array.from(byGoal.values()), scanned: keys.length, errors: Array.from(new Set(errors)) };
}

/**
 * Finds work items in a project whose text mentions a serial, supplier, or batch but which have
 * no PartGate claim yet: repairs that would bypass the gate if the validator isn't on their workflow.
 */
export async function scanProjectCoverage(options: {
  cloudId: string;
  projectId: string;
  claimedIssueKeys: Set<string>;
  isRecallTicket: (issueKey: string) => boolean;
}): Promise<{ scanned: number; tracked: number; gaps: CoverageGap[]; errors: string[] }> {
  const res = await runPaginatedCuratedQuery(
    SPACE_WORK_ITEMS_QUERY,
    'partgate_spaceWorkItems',
    'jiraSpaceWorkItems',
    { spaceAri: projectAri(options.cloudId, options.projectId) },
    COVERAGE_PAGES
  );

  const gaps: CoverageGap[] = [];
  let tracked = 0;
  for (const edge of res.edges) {
    const node = edge.node;
    if (!node?.key) continue;
    const key = normalizeCode(node.key);
    if (options.claimedIssueKeys.has(key)) {
      tracked++;
      continue;
    }
    if (options.isRecallTicket(key) || (node.summary ?? '').startsWith('[RECALL ACTION]')) continue;
    const parsed = extractClaimFromText(`${node.summary ?? ''}\n${node.description ?? ''}`);
    if (!parsed.hasActionableClaim) continue;
    gaps.push({
      issueKey: key,
      summary: node.summary ?? '',
      statusName: node.status?.name ?? 'Unknown',
      matchedFields: parsed.matchedFields,
      serialNumber: parsed.serialNumber,
      supplierId: parsed.supplierId,
      batchCode: parsed.batchCode,
    });
  }

  return { scanned: res.edges.length, tracked, gaps, errors: res.errors };
}
