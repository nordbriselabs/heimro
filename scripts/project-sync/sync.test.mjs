// @ts-check
/**
 * The project board sync (`sync.mjs`) against a fake GitHub GraphQL API: which mutations it sends
 * for which issue state, and how it fails when the board is not set up.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { createGraphql, main, syncProject } from './sync.mjs';

const PROJECT_ID = 'PVT_board';
const NOW = new Date('2026-11-28T12:00:00Z');
const SEVEN_DAYS_AGO = '2026-11-21T12:00:00.000Z';
const MUTATIONS = ['AddItem', 'UpdateField', 'ClearField', 'ArchiveItem', 'UnarchiveItem'];

/** @param {string} field @param {string} option */
const optionId = (field, option) => `OPT_${field}_${option}`;
/** @param {string} field */
const fieldId = (field) => `FIELD_${field}`;

/**
 * @param {string} name
 * @param {string[]} options
 */
const singleSelect = (name, options) => ({
  id: fieldId(name),
  name,
  dataType: 'SINGLE_SELECT',
  options: options.map((option) => ({ id: optionId(name, option), name: option })),
});
/** @param {string} name */
const dateField = (name) => ({ id: fieldId(name), name, dataType: 'DATE' });

/** @typedef {{ id: string, name: string, dataType: string, options?: { id: string, name: string }[] }} FieldNode */

/**
 * The fields of a board set up as in docs/agent-team.md, plus two built-in ones.
 * @returns {FieldNode[]}
 */
const boardFields = () => [
  { id: fieldId('Title'), name: 'Title', dataType: 'TITLE' },
  singleSelect('Status', [
    'Backlog',
    'Bereit',
    'In Arbeit',
    'Blockiert',
    'Wartet auf dich',
    'Angehalten',
    'Done',
  ]),
  singleSelect('Priorität', ['Hoch', 'Mittel', 'Niedrig']),
  singleSelect('Größe', ['S', 'M', 'L']),
  dateField('Start'),
  dateField('Ziel'),
  dateField('Ende'),
  { id: fieldId('Milestone'), name: 'Milestone', dataType: 'MILESTONE' },
];

/**
 * A project item as GitHub returns it. `values` maps field names to an option name (single
 * select) or a date; GitHub answers `{}` for values of other field types (here: the title).
 * @param {{ id?: string, projectId?: string, archived?: boolean, values?: Record<string, string> }} [options]
 */
const projectItem = ({
  id = 'ITEM_1',
  projectId = PROJECT_ID,
  archived = false,
  values = {},
} = {}) => ({
  id,
  isArchived: archived,
  project: { id: projectId },
  fieldValues: {
    nodes: [
      {},
      ...Object.entries(values).map(([field, value]) =>
        /^\d{4}-\d{2}-\d{2}$/.test(value)
          ? { date: value, field: { id: fieldId(field) } }
          : { optionId: optionId(field, value), field: { id: fieldId(field) } },
      ),
    ],
  },
});

/**
 * A closing pull request as the issues query returns it.
 * @param {{ isDraft?: boolean, state?: string, createdAt?: string, labels?: string[] }} [options]
 */
const pullRequestNode = ({
  isDraft = false,
  state = 'OPEN',
  createdAt = '2026-11-22T10:00:00Z',
  labels = [],
} = {}) => ({ isDraft, state, createdAt, labels: { nodes: labels.map((name) => ({ name })) } });

/**
 * An issue as the issues query returns it.
 * @param {{
 *   id?: string, state?: 'OPEN' | 'CLOSED', stateReason?: string | null, closedAt?: string | null,
 *   labels?: string[], dueOn?: string | null, pullRequests?: (object | null)[], items?: object[],
 * }} [options]
 */
const issueNode = ({
  id = 'ISSUE_1',
  state = 'OPEN',
  stateReason = null,
  closedAt = null,
  labels = [],
  dueOn = null,
  pullRequests = [],
  items = [],
} = {}) => ({
  id,
  state,
  stateReason,
  closedAt,
  labels: { nodes: labels.map((name) => ({ name })) },
  milestone: dueOn ? { dueOn } : null,
  closedByPullRequestsReferences: { nodes: pullRequests },
  projectItems: { nodes: items },
});

/**
 * A fake GraphQL API. `open` and `closed` are the pages of the issues query per state.
 * @param {{ fields?: FieldNode[], project?: object | null, open?: object[][], closed?: object[][] }} [options]
 */
const fakeGithub = ({ fields = boardFields(), project, open = [[]], closed = [[]] } = {}) => {
  /** @type {{ operation: string, variables: any }[]} */
  const calls = [];
  /**
   * @param {string} query
   * @param {any} variables
   */
  const graphql = async (query, variables) => {
    const operation = /^\s*(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? 'unnamed';
    calls.push({ operation, variables });
    if (operation === 'ProjectFields') {
      const board = project === undefined ? { id: PROJECT_ID, fields: { nodes: fields } } : project;
      return { organization: { projectV2: board } };
    }
    if (operation === 'Issues') {
      const pages = variables.states[0] === 'OPEN' ? open : closed;
      const page = variables.after === null ? 0 : Number(variables.after);
      return {
        repository: {
          issues: {
            pageInfo: { hasNextPage: page + 1 < pages.length, endCursor: String(page + 1) },
            nodes: pages[page],
          },
        },
      };
    }
    if (operation === 'AddItem') {
      return { addProjectV2ItemById: { item: { id: `ITEM_NEW_${variables.contentId}` } } };
    }
    if (MUTATIONS.includes(operation)) return { [operation]: { clientMutationId: null } };
    throw new Error(`unexpected operation ${operation}`);
  };
  const writes = () => calls.filter(({ operation }) => MUTATIONS.includes(operation));
  return { graphql, calls, writes };
};

/** @param {ReturnType<typeof fakeGithub>} github */
const sync = (github) =>
  syncProject({
    graphql: github.graphql,
    org: 'nordbriselabs',
    repo: 'nordbriselabs/home-platform',
    projectNumber: 1,
    now: NOW,
  });

const setupHint = 'set it up as in docs/agent-team.md → "Project board".';

describe('syncProject – project fields', () => {
  it('loads the fields of the given project', async () => {
    const github = fakeGithub();
    await sync(github);
    assert.deepEqual(github.calls[0], {
      operation: 'ProjectFields',
      variables: { org: 'nordbriselabs', number: 1 },
    });
  });

  it('rejects when a field is missing, before it reads or writes anything else', async () => {
    const github = fakeGithub({ fields: boardFields().filter(({ name }) => name !== 'Größe') });
    await assert.rejects(sync(github), {
      message: `Project field "Größe" is missing – ${setupHint}`,
    });
    assert.deepEqual(
      github.calls.map(({ operation }) => operation),
      ['ProjectFields'],
    );
  });

  it('rejects when an option is missing', async () => {
    const fields = boardFields().map((field) =>
      field.name === 'Status'
        ? { ...field, options: field.options?.filter(({ name }) => name !== 'Wartet auf dich') }
        : field,
    );
    await assert.rejects(sync(fakeGithub({ fields })), {
      message: `Project field "Status" is missing the option "Wartet auf dich" – ${setupHint}`,
    });
  });

  it('rejects when a field has the wrong type', async () => {
    const fields = boardFields().map((field) =>
      field.name === 'Ende' ? { ...field, dataType: 'TEXT' } : field,
    );
    await assert.rejects(sync(fakeGithub({ fields })), {
      message: `Project field "Ende" is a TEXT field, not a DATE field – ${setupHint}`,
    });
  });

  it('rejects when the project does not exist', async () => {
    await assert.rejects(sync(fakeGithub({ project: null })), {
      message:
        'Project #1 of nordbriselabs not found – check that it exists and that PROJECT_TOKEN may read and write it.',
    });
  });

  it('rejects a repository without its owner', async () => {
    const github = fakeGithub();
    const options = { graphql: github.graphql, org: 'nordbriselabs', projectNumber: 1, now: NOW };
    await assert.rejects(syncProject({ ...options, repo: 'home-platform' }), {
      message: 'Repository "home-platform" is not of the form owner/name.',
    });
    assert.deepEqual(github.calls, []);
  });
});

describe('syncProject – reading issues', () => {
  it('reads open issues, and closed ones updated in the last 7 days, page by page', async () => {
    const github = fakeGithub({ open: [[], []] });
    await sync(github);
    const reads = github.calls.filter(({ operation }) => operation === 'Issues');
    assert.deepEqual(
      reads.map(({ variables }) => variables),
      [
        {
          owner: 'nordbriselabs',
          name: 'home-platform',
          states: ['OPEN'],
          filterBy: {},
          after: null,
        },
        {
          owner: 'nordbriselabs',
          name: 'home-platform',
          states: ['OPEN'],
          filterBy: {},
          after: '1',
        },
        {
          owner: 'nordbriselabs',
          name: 'home-platform',
          states: ['CLOSED'],
          filterBy: { since: SEVEN_DAYS_AGO },
          after: null,
        },
      ],
    );
  });

  it('syncs the issues of every page', async () => {
    const github = fakeGithub({
      open: [[issueNode({ id: 'ISSUE_A' })], [issueNode({ id: 'ISSUE_B' })]],
    });
    const counts = await sync(github);
    assert.equal(counts.added, 2);
  });

  it('leaves issues alone that were closed more than 7 days ago', async () => {
    const old = issueNode({
      state: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-11-20T08:00:00Z',
      items: [projectItem({ values: { Status: 'In Arbeit' } })],
    });
    const github = fakeGithub({ closed: [[old]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 0, archived: 0 });
    assert.deepEqual(github.writes(), []);
  });
});

describe('syncProject – writing the board', () => {
  it('adds an issue without a project item, then sets its fields', async () => {
    const github = fakeGithub({ open: [[issueNode({ labels: ['priority:high'] })]] });
    const counts = await sync(github);
    assert.deepEqual(counts, { added: 1, updated: 1, archived: 0 });
    const [add, ...updates] = github.writes();
    assert.deepEqual(add, {
      operation: 'AddItem',
      variables: { projectId: PROJECT_ID, contentId: 'ISSUE_1' },
    });
    assert.deepEqual(
      updates.map(({ operation, variables }) => ({ operation, ...variables })),
      [
        {
          operation: 'UpdateField',
          projectId: PROJECT_ID,
          itemId: 'ITEM_NEW_ISSUE_1',
          fieldId: fieldId('Status'),
          value: { singleSelectOptionId: optionId('Status', 'Backlog') },
        },
        {
          operation: 'UpdateField',
          projectId: PROJECT_ID,
          itemId: 'ITEM_NEW_ISSUE_1',
          fieldId: fieldId('Priorität'),
          value: { singleSelectOptionId: optionId('Priorität', 'Hoch') },
        },
      ],
    );
  });

  it('adds an issue whose only items are on other projects', async () => {
    const elsewhere = projectItem({ id: 'ITEM_OTHER', projectId: 'PVT_other' });
    const github = fakeGithub({ open: [[issueNode({ items: [elsewhere] })]] });
    await sync(github);
    assert.equal(github.writes().filter(({ operation }) => operation === 'AddItem').length, 1);
  });

  it('writes nothing when every value is already right', async () => {
    const current = issueNode({
      labels: ['ready', 'priority:high', 'size:M'],
      dueOn: '2026-12-20T08:00:00Z',
      pullRequests: [pullRequestNode({ state: 'CLOSED' })],
      items: [
        projectItem({
          values: {
            Status: 'Bereit',
            Priorität: 'Hoch',
            Größe: 'M',
            Start: '2026-11-22',
            Ziel: '2026-12-20',
          },
        }),
      ],
    });
    const github = fakeGithub({ open: [[current]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 0, archived: 0 });
    assert.deepEqual(github.writes(), []);
  });

  it('clears a value that turned empty', async () => {
    const unlabelled = issueNode({
      items: [projectItem({ values: { Status: 'Backlog', Priorität: 'Hoch' } })],
    });
    const github = fakeGithub({ open: [[unlabelled]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 1, archived: 0 });
    assert.deepEqual(github.writes(), [
      {
        operation: 'ClearField',
        variables: { projectId: PROJECT_ID, itemId: 'ITEM_1', fieldId: fieldId('Priorität') },
      },
    ]);
  });

  it('writes a changed date and a changed option', async () => {
    const closed = issueNode({
      state: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-11-27T09:00:00Z',
      items: [projectItem({ values: { Status: 'In Arbeit' } })],
    });
    const github = fakeGithub({ closed: [[closed]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 1, archived: 0 });
    assert.deepEqual(
      github.writes().map(({ variables }) => [variables.fieldId, variables.value]),
      [
        [fieldId('Status'), { singleSelectOptionId: optionId('Status', 'Done') }],
        [fieldId('Ende'), { date: '2026-11-27' }],
      ],
    );
  });

  it('archives the item of an issue closed as not planned', async () => {
    const notPlanned = issueNode({
      state: 'CLOSED',
      stateReason: 'NOT_PLANNED',
      closedAt: '2026-11-27T09:00:00Z',
      items: [projectItem({ values: { Status: 'Backlog' } })],
    });
    const github = fakeGithub({ closed: [[notPlanned]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 0, archived: 1 });
    assert.deepEqual(github.writes(), [
      { operation: 'ArchiveItem', variables: { projectId: PROJECT_ID, itemId: 'ITEM_1' } },
    ]);
  });

  it('does not archive an item twice', async () => {
    const duplicate = issueNode({
      state: 'CLOSED',
      stateReason: 'DUPLICATE',
      closedAt: '2026-11-27T09:00:00Z',
      items: [projectItem({ archived: true })],
    });
    const github = fakeGithub({ closed: [[duplicate]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 0, archived: 0 });
    assert.deepEqual(github.writes(), []);
  });

  it('does not add an issue closed as not planned just to archive it', async () => {
    const notPlanned = issueNode({
      state: 'CLOSED',
      stateReason: 'NOT_PLANNED',
      closedAt: '2026-11-27T09:00:00Z',
    });
    const github = fakeGithub({ closed: [[notPlanned]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 0, archived: 0 });
    assert.deepEqual(github.writes(), []);
  });

  it('brings back the archived item of a reopened issue', async () => {
    const reopened = issueNode({
      stateReason: 'REOPENED',
      items: [projectItem({ archived: true, values: { Status: 'Backlog' } })],
    });
    const github = fakeGithub({ open: [[reopened]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 1, archived: 0 });
    assert.deepEqual(github.writes(), [
      { operation: 'UnarchiveItem', variables: { projectId: PROJECT_ID, itemId: 'ITEM_1' } },
    ]);
  });

  it('leaves the archived item of a closed issue archived', async () => {
    const archivedByHand = issueNode({
      state: 'CLOSED',
      stateReason: 'COMPLETED',
      closedAt: '2026-11-27T09:00:00Z',
      items: [projectItem({ archived: true, values: { Status: 'In Arbeit' } })],
    });
    const github = fakeGithub({ closed: [[archivedByHand]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 0, archived: 0 });
    assert.deepEqual(github.writes(), []);
  });

  it('reads the labels of the closing pull requests', async () => {
    const asks = issueNode({
      labels: ['ready'],
      pullRequests: [pullRequestNode({ isDraft: true, labels: ['needs-decision'] })],
      items: [projectItem({ values: { Status: 'In Arbeit', Start: '2026-11-22' } })],
    });
    const github = fakeGithub({ open: [[asks]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 1, archived: 0 });
    assert.deepEqual(
      github.writes().map(({ variables }) => [variables.fieldId, variables.value]),
      [[fieldId('Status'), { singleSelectOptionId: optionId('Status', 'Wartet auf dich') }]],
    );
  });

  it('ignores pull requests GitHub does not show to the token', async () => {
    const hidden = issueNode({
      pullRequests: [null, pullRequestNode({ isDraft: true, createdAt: '2026-11-25T10:00:00Z' })],
      items: [projectItem({ values: { Status: 'In Arbeit', Start: '2026-11-25' } })],
    });
    const github = fakeGithub({ open: [[hidden]] });
    assert.deepEqual(await sync(github), { added: 0, updated: 0, archived: 0 });
  });
});

describe('createGraphql', () => {
  /**
   * A fake `fetch` that records its request and answers `body` with `status`.
   * @param {number} status
   * @param {unknown} body
   */
  const fakeFetch = (status, body) => {
    /** @type {{ url: string, init: any }[]} */
    const requests = [];
    /** @type {typeof fetch} */
    const request = async (url, init) => {
      requests.push({ url: String(url), init });
      return new Response(JSON.stringify(body), { status });
    };
    return { request, requests };
  };

  it('posts the query with the token and returns the data', async () => {
    const { request, requests } = fakeFetch(200, {
      data: { viewer: { login: 'nordbrise-agent' } },
    });
    const graphql = createGraphql({ token: 'test-token', fetch: request });
    const data = await graphql('query Viewer { viewer { login } }', { a: 1 });
    assert.deepEqual(data, { viewer: { login: 'nordbrise-agent' } });
    const [{ url, init }] = requests;
    assert.equal(url, 'https://api.github.com/graphql');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.authorization, 'bearer test-token');
    assert.deepEqual(JSON.parse(init.body), {
      query: 'query Viewer { viewer { login } }',
      variables: { a: 1 },
    });
  });

  it('rejects an HTTP error with its status', async () => {
    const { request } = fakeFetch(401, { message: 'Bad credentials' });
    const graphql = createGraphql({ token: 'test-token', fetch: request });
    await assert.rejects(graphql('query Viewer { viewer { login } }', {}), {
      message:
        'GitHub GraphQL API answered HTTP 401: {"message":"Bad credentials"} – check PROJECT_TOKEN (docs/agent-team.md → "Project board").',
    });
  });

  it('rejects GraphQL errors', async () => {
    const { request } = fakeFetch(200, {
      data: null,
      errors: [{ message: 'Resource not accessible by personal access token' }],
    });
    const graphql = createGraphql({ token: 'test-token', fetch: request });
    await assert.rejects(graphql('query Viewer { viewer { login } }', {}), {
      message: 'GitHub GraphQL API: Resource not accessible by personal access token',
    });
  });
});

describe('main', () => {
  const env = { PROJECT_TOKEN: 'test-token', GITHUB_REPOSITORY: 'nordbriselabs/home-platform' };

  it('needs PROJECT_TOKEN', async () => {
    await assert.rejects(main({ env: { GITHUB_REPOSITORY: env.GITHUB_REPOSITORY } }), {
      message:
        'PROJECT_TOKEN is not set – store the token as a secret of the environment "project-board" as in docs/agent-team.md → "Project board".',
    });
  });

  it('needs GITHUB_REPOSITORY', async () => {
    await assert.rejects(main({ env: { PROJECT_TOKEN: 'test-token' } }), {
      message:
        'GITHUB_REPOSITORY is not set – GitHub Actions sets it, e.g. "nordbriselabs/home-platform".',
    });
  });

  it('syncs project #1 of nordbriselabs and prints the counts', async () => {
    const github = fakeGithub({ open: [[issueNode()]] });
    /** @type {typeof fetch} */
    const request = async (_url, init) => {
      const { query, variables } = JSON.parse(String(init?.body));
      return Response.json({ data: await github.graphql(query, variables) });
    };
    /** @type {string[]} */
    const lines = [];
    const counts = await main({ env, fetch: request, log: (line) => lines.push(line) });
    assert.deepEqual(counts, { added: 1, updated: 1, archived: 0 });
    assert.deepEqual(github.calls[0].variables, { org: 'nordbriselabs', number: 1 });
    assert.deepEqual(lines, ['Project sync: 1 added, 1 updated, 0 archived.']);
  });
});

describe('sync.mjs as a script', () => {
  it('runs main and fails with its message and exit code 1', () => {
    const script = fileURLToPath(new URL('./sync.mjs', import.meta.url));
    const result = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^project-sync: PROJECT_TOKEN is not set – /);
    assert.equal(result.stdout, '');
  });
});

describe('.github/workflows/project-sync.yml', () => {
  it('pins every action to a full commit SHA, with its tag in a comment', () => {
    const workflow = readFileSync(
      new URL('../../.github/workflows/project-sync.yml', import.meta.url),
      'utf8',
    );
    const steps = [...workflow.matchAll(/^\s*- uses: (\S+)(.*)$/gm)];
    assert.deepEqual(
      steps.map(([, action]) => action.split('@')[0]),
      ['actions/checkout', 'actions/setup-node'],
    );
    for (const [, action, comment] of steps) {
      assert.match(action, /^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/, action);
      assert.match(comment, /^ # v\d+$/, action);
    }
  });
});
