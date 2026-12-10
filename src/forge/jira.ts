import api, { route } from '@forge/api';

/** Shared Jira REST helpers. Callers choose whether a request runs as the user or as the app. */

export type Actor = 'user' | 'app';

function client(actor: Actor) {
  return actor === 'user' ? api.asUser() : api.asApp();
}

export interface AdfTextNode {
  type: 'text';
  text: string;
  marks?: Array<{ type: 'strong' | 'code' | 'em' }>;
}

export function paragraph(...nodes: Array<AdfTextNode | string>) {
  return {
    type: 'paragraph',
    content: nodes.map((n) => (typeof n === 'string' ? { type: 'text', text: n } : n)),
  };
}

export const strong = (text: string): AdfTextNode => ({ type: 'text', text, marks: [{ type: 'strong' }] });
export const code = (text: string): AdfTextNode => ({ type: 'text', text, marks: [{ type: 'code' }] });

export function doc(...blocks: unknown[]) {
  return { type: 'doc', version: 1, content: blocks };
}

export async function addComment(
  actor: Actor,
  issueKey: string,
  body: unknown
): Promise<{ ok: boolean; status: number; error?: string }> {
  const res = await client(actor).requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  if (res.ok) return { ok: true, status: res.status };
  const detail = await res.text();
  return { ok: false, status: res.status, error: `HTTP ${res.status}: ${detail.slice(0, 160)}` };
}

interface ProjectIssueType {
  id: string;
  name: string;
  subtask?: boolean;
}

/** Picks a standard (non-subtask) issue type, preferring Task, so ticket creation works on any template. */
export async function resolveIssueType(
  actor: Actor,
  projectKey: string
): Promise<{ id: string; name: string }> {
  const res = await client(actor).requestJira(route`/rest/api/3/project/${projectKey}`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Project lookup for "${projectKey}" failed (${res.status}): ${errText.slice(0, 160)}`);
  }
  const project = (await res.json()) as { issueTypes?: ProjectIssueType[] };
  const standard = (project.issueTypes ?? []).filter((t) => !t.subtask);
  const chosen =
    standard.find((t) => t.name.toLowerCase() === 'task') ??
    standard.find((t) => t.name.toLowerCase() !== 'epic') ??
    standard[0];
  if (!chosen) {
    throw new Error(`No standard issue types found in project "${projectKey}".`);
  }
  return { id: chosen.id, name: chosen.name };
}

export async function createIssue(
  actor: Actor,
  projectKey: string,
  issueTypeId: string,
  summary: string,
  description: unknown
): Promise<string> {
  const res = await client(actor).requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        project: { key: projectKey },
        summary: summary.slice(0, 250),
        issuetype: { id: issueTypeId },
        description,
      },
    }),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Creating issue in ${projectKey} failed (${res.status}): ${errText.slice(0, 200)}`);
  }
  const data = (await res.json()) as { key: string };
  return data.key;
}

/** Links two issues with the built-in "Relates" type. Returns false if the site lacks that link type. */
export async function linkRelates(actor: Actor, fromKey: string, toKey: string): Promise<boolean> {
  try {
    const res = await client(actor).requestJira(route`/rest/api/3/issueLink`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: { name: 'Relates' },
        inwardIssue: { key: fromKey },
        outwardIssue: { key: toKey },
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}
