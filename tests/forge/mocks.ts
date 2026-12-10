/**
 * In-memory stand-ins for @forge/kvs, @forge/api and @forge/resolver.
 * Every storage call yields to the event loop so concurrent callers interleave the way
 * they would against the real service, which is what the race-condition tests rely on.
 */

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const clone = <T>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

export const store = new Map<string, unknown>();
export const kvsFailures = { failNextSet: false };

function queryBuilder() {
  let prefix = '';
  let limit = 100;
  let cursor = 0;
  const builder = {
    where(_prop: 'key', clause: { values: [string] }) {
      prefix = clause.values[0];
      return builder;
    },
    limit(n: number) {
      limit = n;
      return builder;
    },
    cursor(c: string) {
      cursor = Number(c);
      return builder;
    },
    async getMany() {
      await tick();
      const keys = Array.from(store.keys()).filter((k) => k.startsWith(prefix)).sort();
      const slice = keys.slice(cursor, cursor + limit);
      const next = cursor + limit < keys.length ? String(cursor + limit) : undefined;
      return { results: slice.map((key) => ({ key, value: clone(store.get(key)) })), nextCursor: next };
    },
  };
  return builder;
}

export const kvsModule = {
  kvs: {
    async getSecret(key: string) {
      await tick();
      return clone(store.get(`__secret__:${key}`));
    },
    async setSecret(key: string, value: unknown, options?: { keyPolicy?: string }) {
      await tick();
      const fullKey = `__secret__:${key}`;
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(fullKey)) {
        throw new Error(`Key already exists: ${key}`);
      }
      store.set(fullKey, clone(value));
    },

    async get(key: string) {
      await tick();
      return clone(store.get(key));
    },
    async set(key: string, value: unknown, options?: { keyPolicy?: string }) {
      await tick();
      if (kvsFailures.failNextSet) {
        kvsFailures.failNextSet = false;
        throw new Error('KVS unavailable');
      }
      if (options?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
        throw new Error('KEY_ALREADY_EXISTS');
      }
      store.set(key, clone(value));
    },
    async delete(key: string) {
      await tick();
      store.delete(key);
    },
    query: () => queryBuilder(),
  },
};

export interface JiraCall {
  actor: 'user' | 'app';
  path: string;
  method: string;
  body?: unknown;
}

export const jira = {
  calls: [] as JiraCall[],
  /** Permissions the current user holds, per issue or project key. Missing key = not visible (404). */
  permissions: {} as Record<string, string[]>,
  globalPermissions: [] as string[],
  groups: [] as string[],
  accountId: 'acct-current-user',
  nextIssueNumber: 100,
  /** Teamwork Graph responses keyed by curated field name; each value is a list of pages of nodes. */
  graph: {} as Record<string, Array<Array<Record<string, unknown>>>>,
  graphErrors: {} as Record<string, string[]>,
  graphCalls: [] as Array<{ operationName: string; variables: Record<string, unknown> }>,
  /** Issue key -> { id, projectId } for GET /issue/{key}. */
  issues: {} as Record<string, { id: string; projectId: string; summary?: string }>,
};

async function handleGraph(query: string, variables: Record<string, unknown>, operationName: string) {
  await tick();
  jira.graphCalls.push({ operationName, variables });
  const field = /\{\s*(\w+)\(/.exec(query)?.[1] ?? '';
  const errors = jira.graphErrors[field];
  if (errors?.length && /displayName|owner \{/.test(query)) {
    return respond(200, { data: { [field]: null }, errors: errors.map((message) => ({ message })) });
  }
  const pages = jira.graph[field] ?? [[]];
  const pageIdx = variables.after ? Number(variables.after) : 0;
  const nodes = pages[pageIdx] ?? [];
  const hasNextPage = pageIdx + 1 < pages.length;
  return respond(200, {
    data: {
      [field]: {
        edges: nodes.map((node) => ({ node })),
        pageInfo: { hasNextPage, endCursor: hasNextPage ? String(pageIdx + 1) : null },
      },
    },
  });
}

function respond(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

async function handle(actor: 'user' | 'app', path: string, init?: { method?: string; body?: string }) {
  await tick();
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(init.body) : undefined;
  jira.calls.push({ actor, path, method, body });
  const url = new URL(path, 'https://jira.test');

  if (url.pathname === '/rest/api/3/mypermissions') {
    const scope = url.searchParams.get('issueKey') ?? url.searchParams.get('projectKey');
    const requested = (url.searchParams.get('permissions') ?? '').split(',');
    let held: string[];
    if (scope) {
      if (!(scope in jira.permissions)) return respond(404, { errorMessages: ['Not found'] });
      held = [...jira.permissions[scope], ...jira.globalPermissions];
    } else {
      held = jira.globalPermissions;
    }
    const permissions: Record<string, { havePermission: boolean }> = {};
    for (const p of requested) permissions[p] = { havePermission: held.includes(p) };
    return respond(200, { permissions });
  }
  if (url.pathname === '/rest/api/3/myself') {
    return respond(200, { accountId: jira.accountId, groups: { items: jira.groups.map((name) => ({ name })) } });
  }
  if (/\/rest\/api\/3\/issue\/[^/]+\/comment$/.test(url.pathname) && method === 'POST') {
    return respond(201, { id: '1' });
  }
  const issueMatch = /^\/rest\/api\/3\/issue\/([^/]+)$/.exec(url.pathname);
  if (issueMatch && method === 'GET') {
    const info = jira.issues[decodeURIComponent(issueMatch[1])];
    if (!info) return respond(404, { errorMessages: ['Issue does not exist'] });
    return respond(200, { id: info.id, fields: { project: { id: info.projectId }, summary: info.summary ?? '' } });
  }
  if (url.pathname === '/rest/api/3/issue' && method === 'POST') {
    const projectKey = body?.fields?.project?.key ?? 'REP';
    return respond(201, { key: `${projectKey}-${jira.nextIssueNumber++}` });
  }
  if (url.pathname.startsWith('/rest/api/3/project/')) {
    return respond(200, { issueTypes: [{ id: '10001', name: 'Task', subtask: false }] });
  }
  if (url.pathname === '/rest/api/3/issueLink') return respond(201, {});
  return respond(404, { errorMessages: [`Unmocked ${method} ${url.pathname}`] });
}

export const apiModule = {
  default: {
    asUser: () => ({
      requestJira: (p: string, i?: any) => handle('user', p, i),
      requestTeamworkGraph: (q: string, v: Record<string, unknown>, op: string) => handleGraph(q, v, op),
    }),
    asApp: () => ({ requestJira: (p: string, i?: any) => handle('app', p, i) }),
  },
  route: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce(
      (acc, s, i) => acc + s + (i < values.length ? encodeURIComponent(String(values[i])) : ''),
      ''
    ),
};

export class MockResolver {
  private defs: Record<string, (req: any) => Promise<any>> = {};
  define(name: string, fn: (req: any) => Promise<any>) {
    this.defs[name] = fn;
  }
  getDefinitions() {
    return this.defs;
  }
}

export function resetMocks() {
  store.clear();
  kvsFailures.failNextSet = false;
  jira.calls = [];
  jira.permissions = {};
  jira.globalPermissions = [];
  jira.groups = [];
  jira.accountId = 'acct-current-user';
  jira.nextIssueNumber = 100;
  jira.graph = {};
  jira.graphErrors = {};
  jira.graphCalls = [];
  jira.issues = {};
}
