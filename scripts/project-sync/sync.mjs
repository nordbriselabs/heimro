// @ts-check
/**
 * Mirrors the GitHub state of the repository's issues into the fields of the project board
 * (design "Project board", docs/agent-team.md → "Project board"). Agents never write the board;
 * `.github/workflows/project-sync.yml` runs this script. Usage, with the token in the environment:
 *
 *   PROJECT_TOKEN=… GITHUB_REPOSITORY=nordbriselabs/home-platform node scripts/project-sync/sync.mjs
 *
 * Each run is a full sync of all open issues and of the issues closed in the last 7 days, so a
 * cancelled or failed run is repaired by the next one. It writes a field only when its value
 * differs, archives items but never deletes one, and fails before it writes anything when a field
 * or option of the board is missing.
 *
 * GitHub GraphQL schema objects used (ProjectV2 API, https://docs.github.com/en/graphql):
 * - `Organization.projectV2(number:)` → `ProjectV2.fields(first:)`, nodes of the union
 *   `ProjectV2FieldConfiguration` read through the interface `ProjectV2FieldCommon`
 *   (`id`, `name`, `dataType: ProjectV2FieldType`) and `ProjectV2SingleSelectField.options`;
 * - `Repository.issues(states: [IssueState!], filterBy: IssueFilters { since }, orderBy:,
 *   first:, after:)` with `Issue.stateReason`, `closedAt`, `labels`, `milestone.dueOn`,
 *   `closedByPullRequestsReferences(first:, includeClosedPrs: true)` (`PullRequest.isDraft`,
 *   `state`, `createdAt`, `labels`) and `projectItems(first:, includeArchived: true)` → `ProjectV2Item`
 *   (`id`, `isArchived`, `project.id`, `fieldValues(first:)` with
 *   `ProjectV2ItemFieldSingleSelectValue.optionId` and `ProjectV2ItemFieldDateValue.date`);
 * - mutations `addProjectV2ItemById`, `updateProjectV2ItemFieldValue` (`ProjectV2FieldValue`
 *   with `singleSelectOptionId` or `date`), `clearProjectV2ItemFieldValue`,
 *   `archiveProjectV2Item`, `unarchiveProjectV2Item`.
 */
import { pathToFileURL } from 'node:url';
import { PRIORITY_OPTIONS, SIZE_OPTIONS, STATUS_OPTIONS, deriveFields } from './fields.mjs';

/** @typedef {import('./fields.mjs').IssueState} IssueState */
/** @typedef {Extract<import('./fields.mjs').ItemFields, { archive: false }>} BoardValues */
/** @typedef {Exclude<keyof BoardValues, 'archive'>} FieldKey */
/** @typedef {(query: string, variables: object) => Promise<any>} Graphql */
/** @typedef {{ added: number, updated: number, archived: number }} SyncCounts */
/** @typedef {{ added: boolean, updated: boolean, archived: boolean }} ItemOutcome */
/**
 * A field the script writes, as the board must have it.
 * @typedef {{ key: FieldKey, name: string, type: 'SINGLE_SELECT' | 'DATE', options: readonly string[] }} FieldSpec
 */
/**
 * A board field found on the project: its id, and for single select fields the option ids by name.
 * @typedef {{ key: FieldKey, id: string, type: FieldSpec['type'], optionIds: Map<string, string> }} BoardField
 */
/** @typedef {{ id: string, fields: BoardField[] }} Board */

const GRAPHQL_URL = 'https://api.github.com/graphql';
const ORG = 'nordbriselabs';
const PROJECT_NUMBER = 1;
const RECENTLY_CLOSED_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
/** How much of an HTTP error body goes into the error message. */
const ERROR_BODY_CHARS = 500;
const SETUP_HINT = 'set it up as in docs/agent-team.md → "Project board".';
/** @type {Readonly<ItemOutcome>} */
const NO_CHANGE = Object.freeze({ added: false, updated: false, archived: false });

/** @type {FieldSpec[]} */
const FIELD_SPECS = [
  { key: 'status', name: 'Status', type: 'SINGLE_SELECT', options: STATUS_OPTIONS },
  { key: 'priority', name: 'Priorität', type: 'SINGLE_SELECT', options: PRIORITY_OPTIONS },
  { key: 'size', name: 'Größe', type: 'SINGLE_SELECT', options: SIZE_OPTIONS },
  { key: 'start', name: 'Start', type: 'DATE', options: [] },
  { key: 'target', name: 'Ziel', type: 'DATE', options: [] },
  { key: 'end', name: 'Ende', type: 'DATE', options: [] },
];

// A project has at most 50 fields, so one page holds them all.
const PROJECT_FIELDS_QUERY = `query ProjectFields($org: String!, $number: Int!) {
  organization(login: $org) {
    projectV2(number: $number) {
      id
      fields(first: 50) {
        nodes {
          ... on ProjectV2FieldCommon { id name dataType }
          ... on ProjectV2SingleSelectField { options { id name } }
        }
      }
    }
  }
}`;

// Issues are paged; the connections inside an issue are not – their limits are far above what an
// issue here has (labels, closing PRs, projects, set fields).
const ISSUES_QUERY = `query Issues($owner: String!, $name: String!, $states: [IssueState!], $filterBy: IssueFilters, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(states: $states, filterBy: $filterBy, orderBy: { field: CREATED_AT, direction: ASC }, first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        state
        stateReason
        closedAt
        labels(first: 50) { nodes { name } }
        milestone { dueOn }
        closedByPullRequestsReferences(first: 20, includeClosedPrs: true) {
          nodes { isDraft state createdAt labels(first: 50) { nodes { name } } }
        }
        projectItems(first: 20, includeArchived: true) {
          nodes {
            id
            isArchived
            project { id }
            fieldValues(first: 50) {
              nodes {
                ... on ProjectV2ItemFieldSingleSelectValue { optionId field { ... on ProjectV2FieldCommon { id } } }
                ... on ProjectV2ItemFieldDateValue { date field { ... on ProjectV2FieldCommon { id } } }
              }
            }
          }
        }
      }
    }
  }
}`;

const ADD_ITEM = `mutation AddItem($projectId: ID!, $contentId: ID!) {
  addProjectV2ItemById(input: { projectId: $projectId, contentId: $contentId }) { item { id } }
}`;

const UPDATE_FIELD = `mutation UpdateField($projectId: ID!, $itemId: ID!, $fieldId: ID!, $value: ProjectV2FieldValue!) {
  updateProjectV2ItemFieldValue(input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId, value: $value }) {
    projectV2Item { id }
  }
}`;

const CLEAR_FIELD = `mutation ClearField($projectId: ID!, $itemId: ID!, $fieldId: ID!) {
  clearProjectV2ItemFieldValue(input: { projectId: $projectId, itemId: $itemId, fieldId: $fieldId }) {
    projectV2Item { id }
  }
}`;

const ARCHIVE_ITEM = `mutation ArchiveItem($projectId: ID!, $itemId: ID!) {
  archiveProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) { item { id } }
}`;

const UNARCHIVE_ITEM = `mutation UnarchiveItem($projectId: ID!, $itemId: ID!) {
  unarchiveProjectV2Item(input: { projectId: $projectId, itemId: $itemId }) { item { id } }
}`;

/**
 * Brings the board up to date with the issues of `repo` (`owner/name`): adds missing items,
 * archives the items of issues closed as not planned or duplicate, brings back the archived item
 * of a reopened issue, and writes each field whose value differs. Returns how many items it added,
 * updated and archived.
 * @param {{ graphql: Graphql, org: string, repo: string, projectNumber: number, now?: Date }} options
 * @returns {Promise<SyncCounts>}
 */
export async function syncProject({ graphql, org, repo, projectNumber, now = new Date() }) {
  const [owner, name, ...rest] = repo.split('/');
  if (!owner || !name || rest.length > 0) {
    throw new Error(`Repository "${repo}" is not of the form owner/name.`);
  }
  const board = await loadBoard(graphql, org, projectNumber);
  const since = new Date(now.getTime() - RECENTLY_CLOSED_DAYS * DAY_MS).toISOString();
  const open = await readIssues(graphql, { owner, name, states: ['OPEN'], filterBy: {} });
  // `since` filters by last update; keep only the issues that were also closed since then.
  const closed = await readIssues(graphql, {
    owner,
    name,
    states: ['CLOSED'],
    filterBy: { since },
  });
  const recentlyClosed = closed.filter(({ closedAt }) => Date.parse(closedAt) >= Date.parse(since));

  /** @type {SyncCounts} */
  const counts = { added: 0, updated: 0, archived: 0 };
  for (const issue of [...open, ...recentlyClosed]) {
    const outcome = await syncIssue(graphql, board, issue);
    counts.added += Number(outcome.added);
    counts.updated += Number(outcome.updated);
    counts.archived += Number(outcome.archived);
  }
  return counts;
}

/**
 * The board's id and the fields the script writes. Throws, naming the field or option, when the
 * board is not set up as docs/agent-team.md says.
 * @param {Graphql} graphql
 * @param {string} org
 * @param {number} number
 * @returns {Promise<Board>}
 */
async function loadBoard(graphql, org, number) {
  const data = await graphql(PROJECT_FIELDS_QUERY, { org, number });
  const project = data.organization?.projectV2;
  if (!project) {
    throw new Error(
      `Project #${number} of ${org} not found – check that it exists and that PROJECT_TOKEN may read and write it.`,
    );
  }
  const byName = new Map(present(project.fields.nodes).map((field) => [field.name, field]));
  return {
    id: project.id,
    fields: FIELD_SPECS.map((spec) => boardField(spec, byName.get(spec.name))),
  };
}

/**
 * @param {FieldSpec} spec
 * @param {{ id: string, dataType: string, options?: { id: string, name: string }[] } | undefined} field
 * @returns {BoardField}
 */
function boardField(spec, field) {
  /** @param {string} problem */
  const setupError = (problem) =>
    new Error(`Project field "${spec.name}" ${problem} – ${SETUP_HINT}`);
  if (field === undefined) throw setupError('is missing');
  if (field.dataType !== spec.type) {
    throw setupError(`is a ${field.dataType} field, not a ${spec.type} field`);
  }
  const optionIds = new Map((field.options ?? []).map(({ id, name }) => [name, id]));
  const missing = spec.options.find((option) => !optionIds.has(option));
  if (missing !== undefined) throw setupError(`is missing the option "${missing}"`);
  return { key: spec.key, id: field.id, type: spec.type, optionIds };
}

/**
 * All issues of one query, page by page.
 * @param {Graphql} graphql
 * @param {{ owner: string, name: string, states: string[], filterBy: object }} variables
 * @returns {Promise<any[]>}
 */
async function readIssues(graphql, variables) {
  const issues = [];
  /** @type {string | null} */
  let after = null;
  do {
    const data = await graphql(ISSUES_QUERY, { ...variables, after });
    const { nodes, pageInfo } = data.repository.issues;
    issues.push(...present(nodes));
    after = pageInfo.hasNextPage ? pageInfo.endCursor : null;
  } while (after !== null);
  return issues;
}

/**
 * Brings the board item of one issue (a node of the issues query) up to date.
 * @param {Graphql} graphql
 * @param {Board} board
 * @param {any} issue
 * @returns {Promise<ItemOutcome>}
 */
async function syncIssue(graphql, board, issue) {
  /** @type {Graphql} */
  const write = (query, variables) => graphql(query, { projectId: board.id, ...variables });
  const fields = deriveFields(issueState(issue));
  const item = present(issue.projectItems.nodes).find(({ project }) => project?.id === board.id);

  if (fields.archive) {
    // An issue that never was on the board is not added just to be archived.
    if (item === undefined || item.isArchived) return NO_CHANGE;
    await write(ARCHIVE_ITEM, { itemId: item.id });
    return { ...NO_CHANGE, archived: true };
  }

  if (item === undefined) {
    const data = await write(ADD_ITEM, { contentId: issue.id });
    const itemId = data.addProjectV2ItemById.item.id;
    const changed = await writeFields(write, board, itemId, new Map(), fields);
    return { ...NO_CHANGE, added: true, updated: changed };
  }
  if (item.isArchived) {
    // Only a reopened issue comes back; a closed one may have been archived by hand.
    if (issue.state !== 'OPEN') return NO_CHANGE;
    await write(UNARCHIVE_ITEM, { itemId: item.id });
  }
  const changed = await writeFields(write, board, item.id, currentValues(item), fields);
  return { ...NO_CHANGE, updated: changed || item.isArchived };
}

/**
 * Writes each field of the item whose value differs from `current`; returns whether it wrote one.
 * @param {Graphql} write `graphql` with the project id filled in
 * @param {Board} board
 * @param {string} itemId
 * @param {Map<string, string>} current the item's values by field id: an option id or a date
 * @param {BoardValues} values
 */
async function writeFields(write, board, itemId, current, values) {
  let changed = false;
  for (const field of board.fields) {
    const value = values[field.key];
    const wanted = value === null ? null : storedValue(field, value);
    if (wanted === (current.get(field.id) ?? null)) continue;
    if (wanted === null) {
      await write(CLEAR_FIELD, { itemId, fieldId: field.id });
    } else {
      const input = field.type === 'DATE' ? { date: wanted } : { singleSelectOptionId: wanted };
      await write(UPDATE_FIELD, { itemId, fieldId: field.id, value: input });
    }
    changed = true;
  }
  return changed;
}

/**
 * How the board stores `value`: the option id for a single select field, the date itself for a
 * date field. `loadBoard` checked that every option exists.
 * @param {BoardField} field
 * @param {string} value
 * @returns {string}
 */
function storedValue(field, value) {
  return field.type === 'DATE' ? value : /** @type {string} */ (field.optionIds.get(value));
}

/**
 * The item's single select and date values by field id. GitHub answers `{}` for values of other
 * field types (title, labels, …), which have no `field` here.
 * @param {any} item
 * @returns {Map<string, string>}
 */
function currentValues(item) {
  /** @type {Map<string, string>} */
  const values = new Map();
  for (const value of present(item.fieldValues.nodes)) {
    const fieldId = value.field?.id;
    const stored = value.optionId ?? value.date;
    if (fieldId && stored) values.set(fieldId, stored);
  }
  return values;
}

/**
 * The state `deriveFields` reads, from a node of the issues query.
 * @param {any} issue
 * @returns {IssueState}
 */
function issueState(issue) {
  return {
    state: issue.state,
    stateReason: issue.stateReason ?? null,
    closedAt: issue.closedAt ?? null,
    labels: present(issue.labels.nodes).map(({ name }) => name),
    milestoneDueOn: issue.milestone?.dueOn ?? null,
    // GitHub answers `null` for a pull request the token may not see.
    closingPullRequests: present(issue.closedByPullRequestsReferences.nodes).map(
      ({ isDraft, state, createdAt, labels }) => ({
        isDraft,
        state,
        createdAt,
        labels: present(labels.nodes).map(({ name }) => name),
      }),
    ),
  };
}

/**
 * The nodes of a GraphQL connection without the `null`s GitHub puts in for what it hides.
 * @param {any[]} nodes
 * @returns {any[]}
 */
function present(nodes) {
  return nodes.filter((node) => node !== null && node !== undefined);
}

/**
 * A `graphql` function that posts to GitHub's GraphQL API with `token`. Throws on an HTTP error
 * and on GraphQL errors, so a run fails loudly.
 * @param {{ token: string, fetch: typeof fetch }} options
 * @returns {Graphql}
 */
export function createGraphql({ token, fetch: request }) {
  return async (query, variables) => {
    const response = await request(GRAPHQL_URL, {
      method: 'POST',
      headers: {
        authorization: `bearer ${token}`,
        'content-type': 'application/json',
        'user-agent': 'project-sync',
      },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const body = (await response.text()).slice(0, ERROR_BODY_CHARS);
      throw new Error(
        `GitHub GraphQL API answered HTTP ${response.status}: ${body} – check PROJECT_TOKEN (docs/agent-team.md → "Project board").`,
      );
    }
    const { data, errors } = await response.json();
    if (Array.isArray(errors) && errors.length > 0) {
      const messages = errors.map((/** @type {{ message: string }} */ { message }) => message);
      throw new Error(`GitHub GraphQL API: ${messages.join('; ')}`);
    }
    return data;
  };
}

/**
 * Syncs Project #1 of nordbriselabs with the issues of `GITHUB_REPOSITORY`, with the token in
 * `PROJECT_TOKEN`, and prints the counts.
 * @param {{ env?: Record<string, string | undefined>, fetch?: typeof fetch, log?: (line: string) => void }} [options]
 * @returns {Promise<SyncCounts>}
 */
export async function main({ env = process.env, fetch: request = fetch, log = console.log } = {}) {
  const token = env.PROJECT_TOKEN;
  if (!token) {
    throw new Error(
      'PROJECT_TOKEN is not set – store the token as a secret of the environment "project-board" as in docs/agent-team.md → "Project board".',
    );
  }
  const repo = env.GITHUB_REPOSITORY;
  if (!repo) {
    throw new Error(
      'GITHUB_REPOSITORY is not set – GitHub Actions sets it, e.g. "nordbriselabs/home-platform".',
    );
  }
  const graphql = createGraphql({ token, fetch: request });
  const counts = await syncProject({ graphql, org: ORG, repo, projectNumber: PROJECT_NUMBER });
  log(
    `Project sync: ${counts.added} added, ${counts.updated} updated, ${counts.archived} archived.`,
  );
  return counts;
}

// Only when run as a script, not when a test imports the module.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((/** @type {unknown} */ error) => {
    console.error(`project-sync: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
