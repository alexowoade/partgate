import api, { route } from '@forge/api';
import { normalizeCode } from '../core/gate';
import type { AppSettings } from '../core/types';

/**
 * Authorization helpers. Every check runs as the calling user (asUser), so Jira's own
 * permission scheme, issue security levels, and group membership decide the outcome.
 */

export class PermissionDeniedError extends Error {
  readonly code = 'PERMISSION_DENIED';
  constructor(message: string) {
    super(message);
    this.name = 'PermissionDeniedError';
  }
}

interface MyPermissionsResponse {
  permissions?: Record<string, { havePermission?: boolean }>;
}

/** Reads the caller's account ID from any Forge invocation context shape. */
export function contextAccountId(context: unknown): string | undefined {
  const ctx = context as { accountId?: string; principal?: { accountId?: string } } | undefined;
  const id = ctx?.principal?.accountId ?? ctx?.accountId;
  return id && String(id).trim() ? String(id).trim() : undefined;
}

/** Resolves the caller, falling back to /myself when the context omits the account ID. */
export async function resolveCallerAccountId(context: unknown): Promise<string> {
  const fromContext = contextAccountId(context);
  if (fromContext) return fromContext;
  const res = await api.asUser().requestJira(route`/rest/api/3/myself`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new PermissionDeniedError(`Unable to identify the calling user (HTTP ${res.status}).`);
  }
  const me = (await res.json()) as { accountId?: string };
  if (!me.accountId) throw new PermissionDeniedError('Unable to identify the calling user.');
  return me.accountId;
}

async function fetchMyPermissions(
  scope: { issueKey?: string; projectKey?: string },
  permissions: string[]
): Promise<Record<string, boolean> | null> {
  const perms = permissions.join(',');
  const path = scope.issueKey
    ? route`/rest/api/3/mypermissions?issueKey=${scope.issueKey}&permissions=${perms}`
    : scope.projectKey
      ? route`/rest/api/3/mypermissions?projectKey=${scope.projectKey}&permissions=${perms}`
      : route`/rest/api/3/mypermissions?permissions=${perms}`;

  const res = await api.asUser().requestJira(path, { headers: { Accept: 'application/json' } });
  if (!res.ok) return null; // 400/404: issue or project missing, or not visible to the caller
  const data = (await res.json()) as MyPermissionsResponse;
  const out: Record<string, boolean> = {};
  for (const p of permissions) {
    out[p] = data.permissions?.[p]?.havePermission === true;
  }
  return out;
}

/** Throws unless the caller holds every listed permission on the issue. */
export async function requireIssuePermissions(issueKey: string, permissions: string[]): Promise<void> {
  const granted = await fetchMyPermissions({ issueKey }, permissions);
  if (!granted) {
    throw new PermissionDeniedError(`Issue ${issueKey} does not exist or you cannot view it.`);
  }
  const missing = permissions.filter((p) => !granted[p]);
  if (missing.length > 0) {
    throw new PermissionDeniedError(
      `You lack ${missing.join(', ')} permission on ${issueKey}.`
    );
  }
}

/** True when the caller is a Jira admin or administers the given project. */
export async function canAdministerProject(projectKey: string | undefined): Promise<boolean> {
  const granted = projectKey
    ? await fetchMyPermissions({ projectKey }, ['ADMINISTER_PROJECTS', 'ADMINISTER'])
    : await fetchMyPermissions({}, ['ADMINISTER']);
  return Boolean(granted && (granted.ADMINISTER || granted.ADMINISTER_PROJECTS));
}

export async function requireProjectAdmin(projectKey: string | undefined): Promise<void> {
  if (!(await canAdministerProject(projectKey))) {
    throw new PermissionDeniedError(
      `Only Jira administrators or administrators of project ${projectKey ?? '(unknown)'} can perform this action.`
    );
  }
}

export function projectKeyOf(issueKey: string): string {
  const normalized = normalizeCode(issueKey);
  const idx = normalized.lastIndexOf('-');
  return idx > 0 ? normalized.slice(0, idx) : normalized;
}

/**
 * Splits issue keys into those in projects the caller can browse and a count of hidden ones.
 * One permission call per distinct project keeps this cheap for fleet-wide views.
 */
export async function filterBrowsableIssueKeys(
  issueKeys: string[]
): Promise<{ visible: Set<string>; hiddenCount: number }> {
  const projects = Array.from(new Set(issueKeys.map(projectKeyOf)));
  const browsable = new Set<string>();
  await Promise.all(
    projects.map(async (projectKey) => {
      const granted = await fetchMyPermissions({ projectKey }, ['BROWSE_PROJECTS']);
      if (granted?.BROWSE_PROJECTS) browsable.add(projectKey);
    })
  );
  const visible = new Set<string>();
  let hiddenCount = 0;
  for (const key of issueKeys) {
    if (browsable.has(projectKeyOf(key))) visible.add(normalizeCode(key));
    else hiddenCount++;
  }
  return { visible, hiddenCount };
}

export interface ApproverAuthorization {
  ok: boolean;
  basis: string;
  reason?: string;
}

/**
 * Decides whether the caller may act as second-person approver on an issue.
 * With an approver group configured, membership is required. Otherwise the caller needs
 * TRANSITION_ISSUES on the issue (the same right needed to close it).
 */
export async function authorizeApprover(
  issueKey: string,
  settings: AppSettings
): Promise<ApproverAuthorization> {
  const group = settings.approverGroupName?.trim();
  if (group) {
    const res = await api
      .asUser()
      .requestJira(route`/rest/api/3/myself?expand=groups`, {
        headers: { Accept: 'application/json' },
      });
    if (!res.ok) {
      return { ok: false, basis: `GROUP:${group}`, reason: `Could not read your group membership (HTTP ${res.status}).` };
    }
    const me = (await res.json()) as { groups?: { items?: Array<{ name?: string }> } };
    const member = (me.groups?.items ?? []).some(
      (g) => (g.name ?? '').toLowerCase() === group.toLowerCase()
    );
    return member
      ? { ok: true, basis: `GROUP:${group}` }
      : { ok: false, basis: `GROUP:${group}`, reason: `Only members of the "${group}" group can sign off.` };
  }

  const granted = await fetchMyPermissions({ issueKey }, ['TRANSITION_ISSUES']);
  if (granted?.TRANSITION_ISSUES) {
    return { ok: true, basis: 'PERMISSION:TRANSITION_ISSUES' };
  }
  return {
    ok: false,
    basis: 'PERMISSION:TRANSITION_ISSUES',
    reason: `You need Transition Issues permission on ${issueKey} to sign off.`,
  };
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
