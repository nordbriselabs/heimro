// @ts-check
/**
 * Rules of the merge guard, the PreToolUse hook `.claude/hooks/merge-guard.mjs`.
 *
 * The merge guard protects against accidents. It is not a security boundary: a command built to
 * hide what it does – a script file, an interpreter one-liner, a program name or alias only known
 * at run time – gets past it. The boundary is the ruleset on `main` and `CODEOWNERS`.
 * What only the founder merges – paths by phase and the content checks – is decided in
 * `gate.mjs` ({@link founderGateSplit}). A PR that changes `docs/specs/` and has no founder
 * finding also gets the GitHub checks of `founder-decision.mjs` (ADR-0024): binding lines and
 * `idea` issues. A scope change in a spec is a founder finding (ADR-0033); a record of founder
 * decisions no longer lets the team merge it. The guard blocks:
 *
 * - every merge except three forms, and those only from the main session, while `.claude/` and
 *   `scripts/guard/` in the main checkout match `main`, for a pull request of `origin`'s
 *   repository that changes at least one file and passes the founder gate of the phase, its files
 *   read at the merge base and the head:
 *   - in local sessions exactly `gh pr merge <n> --squash --match-head-commit <sha>
 *     [--delete-branch]` as a command of its own, from a checkout of `origin`'s repository, for a
 *     pull request from this repository (not a fork) into `main` whose head is `<sha>`;
 *   - in cloud sessions (`CLAUDE_CODE_REMOTE=true`) only, the GitHub MCP tool
 *     `merge_pull_request` with `merge_method` `squash` and the owner and repository of `origin`,
 *     for a PR whose fetched head is the tip of a `claude/…` branch on `origin`. The guard does
 *     not ask GitHub about forks or the base branch, and the tool takes no expected head
 *     (a `sha` in its input, if any, must be the fetched head). The ruleset's required checks and
 *     code-owner rule cover a push that lands between the check and the merge; the content checks
 *     do not run again;
 *   - in cloud sessions only, for sessions without the GitHub MCP tools and for every PR that
 *     changes `docs/specs/`, exactly
 *     `gh api -X PUT repos/<owner>/<repo>/pulls/<n>/merge -f merge_method=squash -f sha=<sha>` as
 *     a command of its own, with the checks of the MCP merge; `sha` must be the fetched head,
 *     and GitHub refuses the merge if the head moved after that;
 * - other ways to merge: every other `gh api` merge (REST and GraphQL), anything that names
 *   `api.github.com`, gh
 *   aliases and extensions, flags before the gh command, and auto-merge (`enable_pr_auto_merge`),
 *   which would merge later, unchecked;
 * - commands that print credentials: `gh auth token`, `gh auth status --show-token`,
 *   `gh auth git-credential`, `git credential`;
 * - pushes to `main`: `git push` and `git subtree push` with `main` as a destination, `--all`,
 *   `--mirror` and the matching refspec `:`, a push of the current branch while that branch is
 *   `main` or is pushed to `main` (following `cd` and `git -C`), `git push` through `xargs`,
 *   `gh api` writes to file contents or refs, and the GitHub MCP file tools on `main`;
 * - `claude` started by a subagent: the new session would be a main session;
 * - edits, hides, deletes and dismissals of comments and reviews: `gh api` with PATCH, PUT or
 *   DELETE on a comment or review endpoint, the GraphQL mutations that do it
 *   (`updateIssueComment`, `minimizeComment`, `dismissPullRequestReview`, …),
 *   `gh pr|issue comment --edit-last|--delete-last`, and MCP tools such as
 *   `update_issue_comment`, `delete_…comment`, `minimize_…` and `dismiss_…`;
 * - approvals: `event=APPROVE` in a `gh api` review (fields, query string, `--input` JSON), in a
 *   GraphQL review mutation and in GitHub MCP review tools;
 * - files that `gh api` reads into a request (`-F key=@path`, `--input path`) from outside the
 *   main checkout and the temporary directories, or secret files ({@link SECRET_FILE}).
 *
 * Everything else passes. Reading a command is pure (`commandConcerns`); `guardVerdict` asks git
 * and gh through injected functions and blocks whenever one of them fails.
 */
import { basename, dirname, isAbsolute, resolve, sep } from 'node:path';
import { PHASE, founderGateSplit, touchesSpecs } from './gate.mjs';
import { AGENT_LOGIN } from './identity.mjs';
import { parseCommandLine } from './shell-words.mjs';

/**
 * @typedef {import('./gate.mjs').Phase} Phase
 * @typedef {import('./shell-words.mjs').Word} Word
 * @typedef {{ allow: true } | { allow: false, reason: string }} Verdict
 * @typedef {{ owner: string, repo: string }} RepoName
 * @typedef {{
 *   url: string,
 *   isCrossRepository: boolean,
 *   headRefOid: string,
 *   baseRefName: string,
 * }} PullRequestInfo
 * @typedef {{ kind: 'blocked', reason: string }
 *   | { kind: 'merge', pullNumber: number, headSha: string }
 *   | { kind: 'api-merge', owner: string, repo: string, pullNumber: number, sha: string }
 *   | { kind: 'api-file', path: string, location: string[] | null, reviewBody: boolean }
 *   | { kind: 'github-write', what: string }
 *   | { kind: 'push-of-current-branch', location: string[] | null }} Concern
 *   A push of the current branch carries the `cd` and `git -C` paths it runs in, or null when the
 *   guard cannot tell where git runs or how it is configured. A GitHub write names what writes;
 *   a local session may make it only as the bot.
 * @typedef {{
 *   projectDir: string,
 *   env: Record<string, string | undefined>,
 *   originRepo: (dir: string) => RepoName | null,
 *   fetchForMergeGuard: (dir: string, pullNumber: number) => { main: string, head: string },
 *   agentBranchHeads: (dir: string) => string[],
 *   changedGuardFiles: (dir: string, main: string) => string[],
 *   pullRequestInfo: (cwd: string, pullNumber: number) => PullRequestInfo,
 *   pullRequestFiles: (dir: string, main: string, head: string) => string[],
 *   mergeBase: (dir: string, main: string, head: string) => string,
 *   fileAt: (dir: string, commit: string, path: string) => string | null,
 *   pushDestinations: (dir: string) => string[],
 *   sessionLogin: (projectDir: string, sessionId: string) => string | null,
 *   realPath: (path: string) => string,
 *   isMissing: (path: string) => boolean,
 *   readTextFile: (path: string) => string,
 *   tempDirs: string[],
 *   specPullRequestReason: (
 *     pullNumber: number,
 *     options: { head: string, scopeChanges: boolean },
 *   ) => string | null,
 *   phase?: Phase,
 * }} GuardDeps `projectDir` is the main checkout, where Claude Code runs this hook from. The
 *   functions throw when git or gh fail; the guard then blocks. `agentBranchHeads` lists the
 *   commits of the `claude/…` branches on `origin`. `fileAt` returns null for a file the commit
 *   does not have. `sessionLogin` is the GitHub login the SessionStart hook stored for a session,
 *   null if there is none. `specPullRequestReason` runs the GitHub checks of a PR that changes
 *   `docs/specs/` at `head` (`founder-decision.mjs`) and says why it waits for the founder – a
 *   failed read included – or null. The guard always passes `scopeChanges: false`: scope changes
 *   are founder findings before this runs (ADR-0033).
 *   `phase` defaults to {@link PHASE}; tests set it.
 * @typedef {{
 *   cwd: string | null,
 *   host: string | null,
 *   subagent: boolean,
 *   sessionId: string | null,
 * }} Call
 * @typedef {{ location: string[] | null, gitEnvironment: boolean }} ShellState `location`: the
 *   `cd` steps so far, or null once one cannot be followed; `gitEnvironment`: the command sets a
 *   variable that points git at another repository or configuration.
 * @typedef {ShellState & { command: string, subagent: boolean }} CommandContext
 * @typedef {{
 *   values: Set<string>,
 *   assignments?: boolean,
 *   leading?: number,
 *   lookups?: Set<string>,
 *   chdir?: Set<string>,
 * }} WrapperSpec Options that take a value; `assignments` skips `NAME=value` words, `leading`
 *   positional arguments before the program (the duration of `timeout`), `lookups` are options
 *   that only look a program up instead of starting it (`command -v`), and `chdir` options that
 *   start it in another directory (`env -C`, `sudo -D`).
 * @typedef {{ index: number, wrappers: string[], steps: string[] | null }} Program A program a
 *   simple command starts, with the wrappers in front of it and the directory steps they add
 *   (null if one is only known at run time).
 */

const MAIN = 'main';
const SHELL_TOOLS = new Set(['Bash', 'Monitor']);
/** MCP tools that merge or write files on GitHub, under any server name. */
const GITHUB_MCP_TOOL =
  /^mcp__.+__(merge_pull_request|enable_pr_auto_merge|push_files|create_or_update_file|delete_file)$/i;
/**
 * Any MCP tool: its server and the name after the server prefix (`mcp__<server>__`). Claude Code
 * keeps letters, digits, `_` and `-` in the server name (`github-enterprise`, `my-github`).
 */
const MCP_TOOL = /^mcp__([\w-]+)__(.+)$/;
/** A GitHub MCP server: `github`, `plugin_github_github`, `github-enterprise`, … */
const GITHUB_SERVER = /github/i;
/** GitHub MCP tools that only read: `get_…`, `list_…`, `search_…`, `…_read`, `actions_get`. */
const MCP_READ_TOOL = /^(?:get|list|search)_|_(?:read|get|list)$/;
/**
 * MCP tools that edit, hide, delete or dismiss comments and reviews: `update_issue_comment`,
 * `delete_…comment`, `minimize_comment`, `dismiss_…`. The rule covers GitHub servers only, so
 * `mcp__ccd_session__dismiss_task` is not a comment tool.
 */
const MCP_COMMENT_EDIT_TOOL =
  /(?:update|edit|delete).*comment|comment.*(?:update|edit|delete)|minimize|dismiss/i;
const MCP_MERGE_TOOL = 'merge_pull_request';
const MCP_AUTO_MERGE_TOOL = 'enable_pr_auto_merge';
/** The only merge method the ruleset on `main` allows, and the only one the guard lets through. */
const SQUASH = 'squash';
/** The one merge form agents may run. */
const MERGE_FORM =
  /^gh pr merge ([1-9]\d{0,8}) --squash --match-head-commit ([0-9a-f]{40})(?: --delete-branch)?$/;
const MERGE_FORM_TEXT =
  '`gh pr merge <number> --squash --match-head-commit <head SHA> [--delete-branch]`';
/**
 * The merge form of cloud sessions without the GitHub MCP tools, and of every PR that changes
 * `docs/specs/`: the REST merge endpoint through `gh api`, a squash merge of exactly `sha`.
 */
const API_MERGE_FORM =
  /^gh api -X PUT repos\/([\w.-]+)\/([\w.-]+)\/pulls\/([1-9]\d{0,8})\/merge -f merge_method=squash -f sha=([0-9a-f]{40})$/;
const API_MERGE_FORM_TEXT =
  '`gh api -X PUT repos/<owner>/<repo>/pulls/<number>/merge -f merge_method=squash ' +
  '-f sha=<head SHA>`';
/** A `gh api` endpoint that merges a pull request: `repos/<owner>/<repo>/pulls/<n>/merge`. */
const API_MERGE_ENDPOINT = /^repos\/[^/]+\/[^/]+\/pulls\/[^/]+\/merge$/;
/** Variables that make gh work on another repository or host than the checkout's. */
const REPO_OVERRIDES = ['GH_REPO', 'GH_HOST'];
const GITHUB_API_HOST = 'api.github.com';
/** gh's own commands (gh 2.89). Any other first word is an alias or an extension. */
const GH_COMMANDS = new Set(
  (
    'accessibility actions agent-task alias api attestation auth browse cache codespace ' +
    'completion config copilot cs environment exit-codes ext extension extensions formatting ' +
    'gist gpg-key help issue label licenses mintty org pr preview project reference release ' +
    'repo ruleset run search secret ssh-key status variable version workflow'
  ).split(' '),
);
/** The subcommands of `gh pr`, `gh issue` and `gh label` that only read; all others write. */
const GH_READ_SUBCOMMANDS = new Map([
  ['pr', new Set(['view', 'list', 'status', 'diff', 'checks', 'checkout'])],
  ['issue', new Set(['view', 'list', 'status'])],
  ['label', new Set(['list'])],
]);
/** The only flags allowed before the gh command. */
const GH_ROOT_FLAGS = new Set(['--help', '-h', '--version']);
/** gh flags that take a value, skipped to find the command behind them. */
const GH_FLAG_VALUES = new Set(['-R', '--repo', '--hostname']);
const HELP_FLAGS = new Set(['--help', '-h']);
/** `gh auth status` flags that print the token: `--show-token`, `-t`, `-at`, … */
const SHOW_TOKEN = /^(?:--show-token(?:=.*)?|-[A-Za-z]*t[A-Za-z]*)$/;
/** `gh api` flags that take a value. */
const API_VALUE_FLAGS = new Set(
  (
    '-X --method -H --header -f --raw-field -F --field --input -q --jq -t --template ' +
    '--hostname -p --preview --cache'
  ).split(' '),
);
/** `gh api` short flags without a value, which may come first in a combined flag (`-iX`). */
const API_SWITCH_FLAGS = new Set(['-i']);
const API_FIELD_FLAGS = new Set(['-f', '--raw-field', '-F', '--field']);
/** `gh api` field flags whose `key=@path` value makes gh read a file (`-f` sends it as text). */
const API_TYPED_FIELD_FLAGS = new Set(['-F', '--field']);
/** A typed field that reads a file: `body=@path`. */
const FIELD_FILE = /^[^=]*=@(.*)$/s;
/** Endpoints that write a pull-request review or submit a pending one. */
const REVIEW_ENDPOINT =
  /^(?:repos\/[^/]+\/[^/]+|repositories\/[^/]+)\/pulls\/[^/]+\/reviews(?:\/[^/]+\/events)?$/;
/** `event=APPROVE` in the query string of a review endpoint. */
const QUERY_APPROVE = /[?&]event=\s*approve\b/i;
/** gh's placeholders, as gh matches them; filled in after the guard has read the command. */
const GH_PLACEHOLDER = /:(?:owner|repo|branch)\b|\{[a-z]+\}/;
/** GraphQL mutations that write or submit a pull-request review. */
const GRAPHQL_REVIEW = /(?:add|submit)pullrequestreview\b/;
/** The review event agents never send. */
const APPROVE = 'APPROVE';
/**
 * Files gh may not send even inside the allowed directories, in any letter case (macOS opens
 * `.ENV` as `.env`): `.env…`, `.envrc`, git's own files, keys, credential files and local
 * settings that can hold tokens (`CLAUDE.md` → "Security").
 */
const SECRET_FILE =
  /(?:^|\/)(?:\.env(?:rc|\.[^/]*)?|\.git(?:\/.*)?|\.git-credentials|\.npmrc|\.netrc|\.mcp\.json|settings\.local\.json|credentials[^/]*\.json|[^/]*\.(?:pem|p8|p12|pfx|key))$/i;
/** REST endpoints that write a branch: file contents and refs. */
const BRANCH_WRITE_ENDPOINT = /(?:^|\/)(?:contents|git\/refs?)(?:\/|$)/;
/** GraphQL mutations that merge or write a branch: `mergePullRequest`, `deleteRef`, … */
const GRAPHQL_BRANCH_WRITE = /merge|enqueuepullrequest|createcommitonbranch|updateref|deleteref/;
/**
 * The only REST endpoints a `gh api` write may reach: issues (with their comments, labels and
 * sub-issues), pull requests (with reviews, comments and `ccr/…`), milestones and labels of a
 * repository. Every other write – the repository itself, rulesets, branch protection,
 * collaborators, hooks, keys, environments, Actions settings and secrets, organizations, users,
 * gists – is blocked: an agent fooled by text in an issue could otherwise lift the boundary the
 * ruleset on `main` draws.
 */
const API_WRITE_ALLOWED =
  /^repos\/[^/]+\/[^/]+\/(?:(?:issues|pulls|milestones|labels)(?:\/|$)|actions\/(?:runs\/\d+\/rerun(?:-failed-jobs)?|jobs\/\d+\/rerun)\/?$)/;
/**
 * GraphQL mutations that change settings, access or what exists: repositories, rulesets, branch
 * protection, collaborators and invitations, deploy keys, webhooks, environments, secrets,
 * variables, teams, members, organizations, enterprises, interaction limits, forks, transfers,
 * IP allow lists, settings, sponsorships, packages, deployments, discussions, the user's status
 * and the project board. Matched against the names of fields with arguments (the mutations),
 * not against strings or selections.
 */
const GRAPHQL_SETTINGS_WRITE =
  /repository|ruleset|protection|collaborator|invitation|deploykey|webhook|environment|secret|variable|team|member|organization|enterprise|interactionlimit|fork|transfer|permission|visibility|ipallowlist|setting|sponsor|package|deployment|discussion|userstatus|project|gist|release|workflow/;
/** A GraphQL field with arguments: `updateRepository(`, `x: createIssue (`. */
const GRAPHQL_FIELD_WITH_ARGUMENTS = /([_a-z][_a-z0-9]*)\s*\(/g;
/**
 * GitHub MCP tools that change settings, access or what exists, under any GitHub server:
 * `create_repository`, `fork_repository`, `update_branch_protection`, `add_collaborator`,
 * `run_workflow`, `create_gist`, `projects_write`, … Read tools (`search_repositories`, …) are
 * let through before this rule, and so are the tools in `MCP_SETTINGS_ALLOWED`.
 */
const MCP_SETTINGS_TOOL =
  /repositor|ruleset|protection|collaborat|invit|deploy_?key|hook|environment|secret|variable|team|member|organi[sz]ation|permission|visibility|transfer|archive|workflow|actions_run|gist|project|release|notification|copilot/i;
/**
 * GitHub MCP tools that the settings rule lets through: the secret scan the `security-reviewer`
 * runs, which changes nothing, and re-running a workflow run, which runs nothing new.
 */
const MCP_SETTINGS_ALLOWED = /^(?:run_secret_scanning|rerun_workflow_run|rerun_failed_jobs)$/;
/** `actions_run_trigger` methods that only re-run a workflow run. */
const MCP_RERUN_METHODS = new Set(['rerun_workflow_run', 'rerun_failed_jobs']);
/**
 * gh commands that touch settings, access, code that runs, or content outside issues and pull
 * requests, with the subcommands that only read (or only change the local checkout). Every other
 * subcommand of these commands is blocked.
 */
const GH_SETTINGS_READ_SUBCOMMANDS = new Map([
  ['repo', new Set(['view', 'list', 'clone', 'set-default', 'gitignore', 'license'])],
  ['secret', new Set(['list'])],
  ['variable', new Set(['list', 'get'])],
  ['workflow', new Set(['list', 'view'])],
  ['run', new Set(['list', 'view', 'watch', 'download'])],
  ['cache', new Set(['list'])],
  ['release', new Set(['list', 'view', 'download', 'verify', 'verify-asset'])],
  ['gist', new Set(['list', 'view', 'clone'])],
  ['ssh-key', new Set(['list'])],
  ['gpg-key', new Set(['list'])],
  ['project', new Set(['list', 'view', 'field-list', 'item-list'])],
  ['extension', new Set(['list', 'search', 'browse'])],
  ['extensions', new Set(['list', 'search', 'browse'])],
  ['ext', new Set(['list', 'search', 'browse'])],
  ['codespace', new Set(['list', 'view'])],
  ['cs', new Set(['list', 'view'])],
  ['org', new Set(['list'])],
  ['agent-task', new Set(['list', 'view'])],
]);
/**
 * REST endpoints of comments and reviews: `…/issues/comments/<id>`, `…/pulls/comments/<id>`,
 * commit comments `…/comments/<id>` and `…/pulls/<n>/reviews/…`.
 */
const COMMENT_ENDPOINT = /(?:^|\/)(?:comments|pulls\/[^/]+\/reviews)(?:\/|$)/;
/** Methods that only read or add: on a comment or review endpoint every other one edits. */
const READ_OR_ADD_METHODS = new Set(['GET', 'HEAD', 'POST']);
/**
 * GraphQL mutations that edit, hide, delete or dismiss comments and reviews:
 * `updateIssueComment`, `deletePullRequestReviewComment`, `minimizeComment`,
 * `dismissPullRequestReview`, `updatePullRequestReview`, …
 */
const GRAPHQL_COMMENT_EDIT =
  /(?:update|delete)[a-z]*comment|minimizecomment|dismisspullrequestreview|(?:update|delete)pullrequestreview/;
/** `gh pr comment` and `gh issue comment` flags that edit or delete the last comment. */
const COMMENT_EDIT_FLAGS = /^--(?:edit|delete)-last(?:=|$)/;
/** git's global options that take a separate value. */
const GIT_VALUE_OPTIONS = new Set(
  '-C -c --git-dir --work-tree --namespace --super-prefix --config-env'.split(' '),
);
const GIT_LOCATION_OPTION = /^--(?:git-dir|work-tree)(?:=|$)/;
/** Variables that point git at another repository or configuration than the checkout's. */
const GIT_ENVIRONMENT = /^(?:GIT_DIR|GIT_WORK_TREE|GIT_COMMON_DIR|GIT_CONFIG\w*)=/;
/** `git push` options that take a separate value. */
const PUSH_VALUE_OPTIONS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
const PUSH_EVERY_BRANCH = new Set(['--all', '--mirror', '--branches']);
/** `-n`, the short `--dry-run`, also in a group like `-nu`. */
const DRY_RUN_GROUP = /^-[46dfquv]*n[46dfquv]*$/;
/** git commands that can switch the branch or change where a plain push sends it. */
const BRANCH_CHANGES = new Set(['checkout', 'switch', 'config', 'worktree', 'symbolic-ref']);
/** `git branch` options that set the upstream or rename the current branch. */
const BRANCH_UPSTREAM_OR_RENAME = /^(?:-u|--set-upstream-to(?:=.*)?|--set-upstream|-m|-M|--move)$/;
/** Options that create a new branch and switch to it. */
const NEW_BRANCH_OPTIONS = new Map([
  ['switch', new Set(['-c', '-C', '--create', '--force-create'])],
  ['checkout', new Set(['-b', '-B'])],
]);
/** `npm exec`, `npm x`, `pnpm exec` and `pnpm dlx` run packages, like `npx`. */
const PACKAGE_RUNNER_COMMANDS = new Set(['exec', 'x', 'dlx']);
/** Their options whose value, or the command after them, runs in a shell. */
const PACKAGE_RUNNER_SCRIPT_OPTIONS = new Set(['-c', '--call', '--shell-mode']);
/** `git subtree` options that take a separate value. */
const SUBTREE_VALUE_OPTIONS = new Set(['-P', '--prefix', '-m', '--message', '-b', '--branch']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
/** Shell keywords that can stand before a command: `{ cd x; }`, `if git push; then`, `! cmd`. */
const KEYWORDS = new Set(['{', '!', 'if', 'then', 'else', 'elif', 'do', 'while', 'until']);
/** Builtins whose `name=value` arguments define variables or aliases. */
const DECLARING_BUILTINS = new Set(['alias', 'declare', 'export', 'local', 'readonly', 'typeset']);
/** Builtins that change the directory later commands run in. */
const DIRECTORY_CHANGES = new Set(['cd', 'pushd', 'popd']);
/** `cd` options (`-L`, `-P`, `-e`, `-@`). */
const CD_OPTIONS = /^-[LPe@]+$/;
/** A `pushd` argument that rotates the directory stack: `+1`, `-2`. */
const STACK_ROTATION = /^[+-]\d+$/;
/** Programs that run the argument after `-c` (or `-lc`, `-ec`, …) as a shell script. */
const SCRIPT_RUNNERS = new Set('ash bash dash fish ksh mksh sh zsh flock script su'.split(' '));
const SCRIPT_OPTION = /^-[A-Za-z]*c[A-Za-z]*$/;
/** Programs that start the program named in their arguments. */
const WRAPPERS = new Map(
  /** @type {[string, WrapperSpec][]} */ ([
    ['builtin', { values: new Set() }],
    ['command', { values: new Set(), lookups: new Set(['-v', '-V']) }],
    [
      'env',
      {
        values: new Set(['-C', '--chdir', '-S', '--split-string', '-u', '--unset']),
        assignments: true,
        chdir: new Set(['-C', '--chdir']),
      },
    ],
    ['exec', { values: new Set(['-a']) }],
    [
      'ionice',
      { values: new Set('-c --class -n --classdata -p --pid -P --pgid -u --uid'.split(' ')) },
    ],
    ['nice', { values: new Set(['-n', '--adjustment']) }],
    ['nohup', { values: new Set() }],
    ['npx', { values: new Set(['-c', '--call', '-p', '--package']) }],
    ['setsid', { values: new Set() }],
    ['stdbuf', { values: new Set(['-i', '--input', '-o', '--output', '-e', '--error']) }],
    [
      'sudo',
      {
        values: new Set(
          (
            '-C -D -g -h -p -R -r -T -t -U -u --chdir --close-from --command-timeout --group ' +
            '--host --other-user --prompt --role --type --user'
          ).split(' '),
        ),
        assignments: true,
        chdir: new Set(['-D', '--chdir']),
      },
    ],
    ['time', { values: new Set(['-f', '--format', '-o', '--output']) }],
    ['timeout', { values: new Set(['-k', '--kill-after', '-s', '--signal']), leading: 1 }],
    [
      'xargs',
      {
        values: new Set(
          (
            '-a -d -E -I -L -n -P -s --arg-file --delimiter --max-args --max-chars --max-lines ' +
            '--max-procs'
          ).split(' '),
        ),
      },
    ],
  ]),
);
/** `pnpm dlx` and `pnpm exec`. */
const PNPM_RUNNER = /** @type {WrapperSpec} */ ({
  values: new Set(['--filter', '-F', '--package']),
});
/** How deep `sh -c "eval '…'"` and the like are followed before the guard gives up. */
const MAX_NESTING = 8;
/** How many paths or reasons a message lists before it summarises the rest. */
const LISTED_ITEMS = 10;

/** @type {Verdict} */
const ALLOW = { allow: true };

const NOT_A_MERGE_HINT =
  'If this command is not meant to merge or push, rephrase it so it does not look like one.';
const REASONS = {
  mergeForm:
    `agents merge only with exactly ${MERGE_FORM_TEXT}, as a command of its own – no other ` +
    'flags or order, no quotes, variables, wrappers or chained commands.',
  subagentMerge:
    'only the main session merges, never a subagent. Report back that the PR is ready to merge.',
  githubApiHost:
    `the command names ${GITHUB_API_HOST}. Agents reach the GitHub API only through gh, so a ` +
    `merge or a push cannot slip past the merge guard. ${NOT_A_MERGE_HINT}`,
  ghUnreadable:
    'the gh command or subcommand is only known at run time (a variable or command ' +
    'substitution), so the merge guard cannot tell whether it merges. Write it out.',
  ghFlagFirst:
    'put the command right after `gh` and flags such as `-R` after it (for example ' +
    '`gh issue list -R owner/repo`), so the merge guard can tell what gh runs.',
  ghAlias:
    'gh aliases are off limits for agents: an alias can hide a merge from the merge guard. Run ' +
    'the full gh command instead.',
  credential:
    'the command prints a GitHub token or a stored git credential (`gh auth token`, ' +
    '`gh auth status --show-token`, `gh auth git-credential`, `gh config get oauth_token`, ' +
    '`git credential`, `git-credential-…`). With it a merge could bypass gh and the merge guard, ' +
    'so agents never read credentials.',
  apiUnreadable:
    'the gh api endpoint is only known at run time, so the merge guard cannot tell whether it ' +
    'merges or writes to main. Write the endpoint out.',
  apiMerge:
    `gh api calls that merge are blocked, except exactly ${API_MERGE_FORM_TEXT} as a command of ` +
    'its own in a cloud session – no other flags or order, no quotes, variables, wrappers or ' +
    `chained commands. Locally merges go through ${MERGE_FORM_TEXT}. ${NOT_A_MERGE_HINT}`,
  apiPathUnreadable:
    'the gh api endpoint has a percent-escape, `;`, `\\` or a `.`/`..` segment in its path. ' +
    'GitHub decodes and resolves those, so the merge guard cannot tell which endpoint it reaches. Write the ' +
    'path out plainly, e.g. `repos/owner/repo/issues/1/comments`; values go in fields or the ' +
    'query string.',
  apiPlaceholder:
    'gh fills its placeholders (`{owner}`, `{repo}`, `{branch}`, `:owner`, …) into the endpoint ' +
    'and into `-F` values after the merge guard has read them, from values it does not check, so ' +
    'the guard cannot tell what the call sends. Write the values out, e.g. ' +
    '`repos/nordbriselabs/heimro/…`, or pass text with `-f`.',
  apiFileUnreadable:
    'the file gh reads into this request (`-F key=@…` or `--input …`) is missing or only known at ' +
    'run time, so the merge guard cannot check it. Write the path out, e.g. ' +
    '`-F body=@/tmp/…/comment.md`.',
  apiFileStdin:
    'gh reads this request from stdin (`@-` or `--input -`), which the merge guard cannot check. ' +
    'Write the body to a file in the session scratchpad or the repository and pass its path.',
  approve:
    'agents never approve a pull request: the founder approves. Send the review with ' +
    '`event=COMMENT` instead.',
  reviewEventUnreadable:
    'the review event is only known at run time, comes from a file or sits in a query string ' +
    'that does not decode, so the merge guard cannot tell whether it approves. Write it out: ' +
    '`-f event=COMMENT`.',
  apiMergeLocalSession:
    `${API_MERGE_FORM_TEXT} runs only in cloud sessions (\`CLAUDE_CODE_REMOTE=true\`): local ` +
    'sessions never merge; leave the PR for the founder.',
  apiBranchWrite:
    'gh api writes to file contents or git refs are blocked: they can write straight to main. ' +
    'Commit and push to a feature branch with git, then open a pull request.',
  settingsWrite:
    'agents write to GitHub only on issues, pull requests, milestones and labels. Changes to ' +
    'the repository, its rulesets, branch protection, collaborators, hooks, keys, environments, ' +
    'Actions settings or secrets, to organizations, users, gists, releases, workflows or ' +
    'extensions are blocked: they could lift the boundary the ruleset on main draws. Leave such ' +
    'a change to the founder (`CLAUDE.md` → "Guardrails" → "Merge guard"). If you only meant ' +
    'to read, use GET and put gh flags such as -R after the subcommand (`gh repo view -R o/r`).',
  graphqlUnreadable:
    'the merge guard cannot read this GraphQL query (it is missing or given twice, comes from a ' +
    'file or stdin, or is only known at run time). Pass the query once, inline with -f query=….',
  graphqlBranchWrite:
    'this GraphQL mutation merges or writes a branch (mergePullRequest, ' +
    'enablePullRequestAutoMerge, mergeBranch, createCommitOnBranch, updateRef, deleteRef, …). ' +
    `Merges go through ${MERGE_FORM_TEXT}.`,
  ghPullRequestUnreadable:
    'put the gh pr subcommand right after `gh pr` (for example `gh pr view 12`), so the merge ' +
    'guard can tell whether it merges.',
  gitUnreadable:
    'the git subcommand is only known at run time (a variable or command substitution), so the ' +
    'merge guard cannot tell whether it pushes. Write it out.',
  gitInlineAlias:
    '`git -c alias.…` and `git --config-env alias.…` define an alias that can hide a push from ' +
    'the merge guard. Run the full git command instead.',
  sendPack: '`git send-pack` pushes without the checks of `git push`. Use `git push` instead.',
  pushUnreadable:
    'part of this push is only known at run time (a variable, a command substitution, or ' +
    'arguments that `xargs` adds), so the merge guard cannot tell where it pushes. Write the ' +
    'remote and branch out, e.g. `git push origin my-branch`.',
  pushEveryBranch:
    '`git push --all`, `--branches`, `--mirror` and the refspec `:` push main too. Push one ' +
    'feature branch: `git push origin my-branch`.',
  pushToMain:
    'agents never push to main – it changes only through pull requests. Push a feature branch ' +
    '(`git push origin my-branch`) and open a pull request.',
  pushPattern:
    'a refspec with `*` can push main too. Push one feature branch: `git push origin my-branch`.',
  pushCurrentToMain:
    'this push sends the current branch to main (the branch is main, or it is pushed to main). ' +
    'Agents never push to main: switch to a feature branch, or push it by name with ' +
    '`git push origin HEAD:my-branch`.',
  pushUnknown:
    'the merge guard cannot tell where this push goes. It pushes the current branch, and the ' +
    'guard cannot tell which checkout git runs in or how git is set up: after a branch switch ' +
    'earlier in the command (`git checkout`, `git switch`, `git config`, …), after a `cd` it ' +
    'cannot follow (`cd -`, `cd ~…`, a variable, a `cd` in a subshell), with `--git-dir`, ' +
    '`--work-tree`, `-c` or `--config-env`, with a GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR or ' +
    'GIT_CONFIG… variable, on an attached machine, or because git failed. Name the branch: ' +
    '`git push origin my-branch`.',
  newSession:
    'subagents never start a new Claude Code session: that session would be a main session ' +
    'and could merge. Report back to your caller instead.',
  tooDeep: 'the command nests shells and eval too deeply for the merge guard to read. Simplify it.',
  mcpAutoMerge:
    'agents never turn on auto-merge: GitHub would merge later, without the checks of the merge ' +
    'guard. Merge with `merge_pull_request` from the main session instead, or leave the PR for ' +
    'the founder.',
  mcpSquashOnly:
    '`merge_pull_request` passes only with `merge_method` set to exactly `squash`, the one ' +
    'method the ruleset on main allows. Pass `merge_method: "squash"`.',
  mcpPullNumber:
    '`pullNumber` must be the number of the PR as a positive whole number, such as 12 – not a ' +
    'string. Pass the number without quotes.',
  commentEdit:
    'agents never edit, hide or delete a comment or review, and never dismiss one – ' +
    'the founder reads them as written. Write a new comment instead.',
  mcpLocalSession:
    '`merge_pull_request` runs only in cloud sessions (`CLAUDE_CODE_REMOTE=true`): local ' +
    'sessions never merge; leave the PR for the founder.',
};

/**
 * Decides a PreToolUse call: allows everything that neither merges nor writes to `main`, and a
 * merge only when every check passes.
 * @param {{
 *   tool_name?: unknown,
 *   tool_input?: unknown,
 *   cwd?: unknown,
 *   agent_id?: unknown,
 *   session_id?: unknown,
 * }} input
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
export function guardVerdict(input, deps) {
  const toolName = typeof input.tool_name === 'string' ? input.tool_name : '';
  const toolInput = asRecord(input.tool_input);
  /** @type {Call} */
  const call = {
    cwd: typeof input.cwd === 'string' ? input.cwd : null,
    host: attachedHost(toolInput),
    subagent: typeof input.agent_id === 'string' && input.agent_id !== '',
    sessionId: typeof input.session_id === 'string' ? input.session_id : null,
  };
  const mcp = MCP_TOOL.exec(toolName);
  if (mcp) {
    const verdict = mcpToolVerdict(mcp[1], mcp[2], toolInput, call, deps);
    if (!verdict.allow) return verdict;
  }
  const mcpTool = GITHUB_MCP_TOOL.exec(toolName);
  if (mcpTool) return mcpVerdict({ tool: mcpTool[1].toLowerCase(), toolInput, call }, deps);
  if (!SHELL_TOOLS.has(toolName) || typeof toolInput.command !== 'string') return ALLOW;

  const concerns = commandConcerns(toolInput.command, { subagent: call.subagent });
  // Outright blocks first, then the stored login, so git and gh are only asked when nothing else
  // blocks.
  const ordered = [
    ...concerns.filter(({ kind }) => kind === 'blocked'),
    ...concerns.filter(({ kind }) => kind === 'github-write'),
    ...concerns.filter(({ kind }) => kind !== 'blocked' && kind !== 'github-write'),
  ];
  for (const concern of ordered) {
    const verdict = concernVerdict(concern, call, deps);
    if (!verdict.allow) return verdict;
  }
  return ALLOW;
}

/**
 * @param {Concern} concern
 * @param {Call} call
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function concernVerdict(concern, call, deps) {
  if (concern.kind === 'blocked') return deny(concern.reason);
  if (concern.kind === 'merge') return mergeVerdict(concern, call, deps);
  if (concern.kind === 'api-merge') return apiMergeVerdict(concern, call, deps);
  if (concern.kind === 'api-file') return apiFileVerdict(concern, call, deps);
  if (concern.kind === 'github-write') return identityVerdict(concern.what, call, deps);
  return currentBranchPushVerdict(concern, call, deps);
}

/**
 * The checks that apply to any MCP tool before the merge and file tools get theirs: no GitHub tool
 * edits a comment or review, and a GitHub tool that writes needs the bot's login in a local session.
 * `merge_pull_request` has its own, stricter rule for local sessions.
 * @param {string} server the server name after `mcp__`
 * @param {string} tool the tool name after the server prefix
 * @param {Call} call
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function mcpToolVerdict(server, tool, toolInput, call, deps) {
  const github = GITHUB_SERVER.test(server);
  if (github && MCP_COMMENT_EDIT_TOOL.test(tool)) return deny(REASONS.commentEdit);
  const event = toolInput.event;
  const approves = typeof event === 'string' && event.trim().toUpperCase() === APPROVE;
  if (github && /review/i.test(tool) && approves) return deny(REASONS.approve);
  const name = tool.toLowerCase();
  const githubWrite = github && name !== MCP_MERGE_TOOL && !MCP_READ_TOOL.test(name);
  const rerun =
    MCP_SETTINGS_ALLOWED.test(name) ||
    (name === 'actions_run_trigger' && MCP_RERUN_METHODS.has(String(toolInput.method)));
  if (githubWrite && MCP_SETTINGS_TOOL.test(name) && !rerun) return deny(REASONS.settingsWrite);
  return githubWrite ? identityVerdict(`the GitHub MCP tool \`${tool}\``, call, deps) : ALLOW;
}

/**
 * A GitHub write passes in a cloud session, which acts as the bot. A local session may make it
 * only when the SessionStart hook stored `nordbrise-agent` as its login; a missing or unreadable
 * file blocks. On an attached machine the write would use that machine's login, which the guard
 * cannot see, so it blocks there in every session.
 * @param {string} what
 * @param {Call} call
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function identityVerdict(what, call, deps) {
  if (call.host !== null) {
    return deny(
      `${what} would write to GitHub on the attached machine "${call.host}", where the merge ` +
        "guard cannot tell which login it uses. Write to GitHub only from this session's own " +
        'environment.',
    );
  }
  if (deps.env.CLAUDE_CODE_REMOTE === 'true') return ALLOW;
  /** @type {string | null} */
  let login = null;
  try {
    login = call.sessionId === null ? null : deps.sessionLogin(deps.projectDir, call.sessionId);
  } catch {
    login = null;
  }
  if (login === AGENT_LOGIN) return ALLOW;
  return deny(
    `${what} writes to GitHub, and this local session acts on GitHub as ` +
      `${login ?? 'no stored login'}, not as ${AGENT_LOGIN} (the SessionStart hook stores the ` +
      'login in .git/claude-identity/<session id>). Agents in local sessions write to GitHub only ' +
      'as the bot: write nothing and tell the founder to set up the bot login ' +
      '(docs/agent-team.md → "Local sessions"), then start a new session.',
  );
}

/**
 * What the merge guard has to look at in the shell command `command`: parts it blocks outright,
 * a merge to check, and pushes whose destination depends on the current branch.
 * @param {string} command
 * @param {{ subagent: boolean }} caller
 * @returns {Concern[]}
 */
export function commandConcerns(command, { subagent }) {
  /** @type {Concern[]} */
  const concerns = [];
  /**
   * @param {string} source
   * @param {number} depth
   * @param {ShellState} inherited
   */
  const read = (source, depth, inherited) => {
    if (depth > MAX_NESTING) {
      concerns.push(blocking(REASONS.tooDeep));
      return;
    }
    const commands = parseCommandLine(source);
    const setsGitEnvironment = commands.some(({ words }) =>
      words.some(({ value }) => GIT_ENVIRONMENT.test(value)),
    );
    /** @type {ShellState} */
    const state = {
      location: inherited.location,
      gitEnvironment: inherited.gitEnvironment || setsGitEnvironment,
    };
    for (const { words, scoped } of commands) {
      concerns.push(...simpleCommandConcerns(words, { ...state, command, subagent }));
      for (const script of nestedScripts(words)) read(script, depth + 1, state);
      state.location = locationAfter(words, scoped, state.location);
    }
  };
  // The hook reads the current branch before the command runs, so after a branch switch in the
  // command it cannot tell what a plain push sends.
  read(command, 0, { location: switchesBranch(command, 0) ? null : [], gitEnvironment: false });
  return concerns;
}

/**
 * Whether `source`, or a script it runs, switches the branch or changes where a plain push sends
 * it: `git checkout`, `switch`, `config`, `worktree`, `symbolic-ref`, `branch -u` or `-m`.
 * Creating a new branch with a plain name other than main does not count.
 * @param {string} source
 * @param {number} depth
 * @returns {boolean}
 */
function switchesBranch(source, depth) {
  if (depth > MAX_NESTING) return true;
  return parseCommandLine(source).some(
    ({ words }) =>
      words.some(
        (word, index) => programName(word) === 'git' && changesBranch(words.slice(index + 1)),
      ) || nestedScripts(words).some((script) => switchesBranch(script, depth + 1)),
  );
}

/**
 * @param {Word[]} args the words after `git`
 */
function changesBranch(args) {
  const index = gitSubcommandIndex(args);
  const subcommand = args[index];
  if (!subcommand) return false;
  if (subcommand.dynamic) return true;
  const name = subcommand.value.toLowerCase();
  const rest = args.slice(index + 1);
  if (name === 'branch') {
    return rest.some((word) => word.dynamic || BRANCH_UPSTREAM_OR_RENAME.test(word.value));
  }
  return BRANCH_CHANGES.has(name) && !createsBranch(name, rest);
}

/**
 * Exactly `git switch -c <name>` or `git checkout -b <name>`, for a plain name that is not main.
 * @param {string} subcommand
 * @param {Word[]} rest the words after the subcommand
 */
function createsBranch(subcommand, rest) {
  const [option, name, ...more] = rest;
  const options = NEW_BRANCH_OPTIONS.get(subcommand);
  return (
    options !== undefined &&
    option !== undefined &&
    options.has(option.value) &&
    name !== undefined &&
    more.length === 0 &&
    !name.dynamic &&
    !name.value.startsWith('-') &&
    !isMain(refspecDestination(name.value))
  );
}

/**
 * Index of the git subcommand, after git's global options and their values.
 * @param {Word[]} args the words after `git`
 */
function gitSubcommandIndex(args) {
  let index = 0;
  while (index < args.length && args[index].value.startsWith('-')) {
    index += GIT_VALUE_OPTIONS.has(args[index].value) ? 2 : 1;
  }
  return index;
}

/**
 * @param {Word[]} words
 * @param {CommandContext} context
 * @returns {Concern[]}
 */
function simpleCommandConcerns(words, context) {
  /** @type {Concern[]} */
  const concerns = [];
  if (words.some((word) => word.value.toLowerCase().includes(GITHUB_API_HOST))) {
    concerns.push(blocking(REASONS.githubApiHost));
  }
  const programs = invokedPrograms(words);
  for (const program of programs) {
    const afterProgram = words.slice(program.index + 1);
    if (programName(words[program.index])?.startsWith('git-credential')) {
      concerns.push(blocking(REASONS.credential));
    }
    if (words[program.index].dynamic && afterProgram[0] && !afterProgram[0].dynamic) {
      // A program only known at run time may be gh or git: read its arguments as theirs.
      concerns.push(
        ...ghConcerns(afterProgram, context, 'guessed'),
        ...gitConcerns(afterProgram, gitContext(context, program)),
      );
    }
  }
  const started = new Map(programs.map((program) => [program.index, program]));
  words.forEach((word, index) => {
    const name = programName(word);
    const program = started.get(index);
    const args = words.slice(index + 1);
    if (name === 'gh') {
      concerns.push(...ghConcerns(args, context, program ? 'invoked' : 'mentioned'));
    }
    if (name === 'git') concerns.push(...gitConcerns(args, gitContext(context, program)));
    if (context.subagent && program && startsClaudeSession(word, name)) {
      concerns.push(blocking(REASONS.newSession));
    }
  });
  return concerns;
}

/**
 * The context of a git that `program` starts: the directory steps of its wrappers added to the
 * location, and whether `xargs` adds arguments to it.
 * @param {CommandContext} context
 * @param {Program | undefined} program undefined for a git that is only an argument
 * @returns {CommandContext & { viaXargs: boolean }}
 */
function gitContext(context, program) {
  if (!program) return { ...context, viaXargs: false };
  const location =
    context.location === null || program.steps === null
      ? null
      : [...context.location, ...program.steps];
  return { ...context, location, viaXargs: program.wrappers.includes('xargs') };
}

/**
 * The programs a simple command starts: its first word after variable assignments and, through
 * wrappers such as `env`, `sudo` or `xargs`, the program each wrapper starts.
 * @param {Word[]} words
 * @returns {Program[]}
 */
function invokedPrograms(words) {
  /** @type {Program[]} */
  const programs = [];
  /** @type {string[]} */
  const wrappers = [];
  /** @type {string[] | null} */
  let steps = [];
  let index = programIndexOf(words);
  while (index !== -1) {
    programs.push({ index, wrappers: [...wrappers], steps });
    const wrapper = wrapperAt(words, index);
    if (!wrapper) break;
    wrappers.push(wrapper.name);
    const wrapped = wrappedProgram(words, wrapper.argsStart, wrapper.spec);
    steps = steps === null || wrapped.steps === null ? null : [...steps, ...wrapped.steps];
    index = wrapped.index;
  }
  return programs;
}

/**
 * The wrapper at `words[index]`, with where its arguments start.
 * @param {Word[]} words
 * @param {number} index
 * @returns {{ name: string, argsStart: number, spec: WrapperSpec } | null}
 */
function wrapperAt(words, index) {
  const name = programName(words[index]);
  if (name === 'pnpm') {
    const runner = words[index + 1]?.value;
    return runner === 'dlx' || runner === 'exec'
      ? { name, argsStart: index + 2, spec: PNPM_RUNNER }
      : null;
  }
  const spec = name === null ? undefined : WRAPPERS.get(name);
  return name !== null && spec ? { name, argsStart: index + 1, spec } : null;
}

/**
 * The program a wrapper starts – its index after the wrapper's options, assignments and leading
 * arguments, -1 if it starts none – and the directories the wrapper's options move it to.
 * @param {Word[]} words
 * @param {number} start
 * @param {WrapperSpec} spec
 * @returns {{ index: number, steps: string[] | null }}
 */
function wrappedProgram(words, start, spec) {
  const { values, assignments = false, leading = 0, lookups, chdir } = spec;
  let skip = leading;
  let optionsEnded = false;
  /** @type {string[] | null} */
  let steps = [];
  for (let index = start; index < words.length; index += 1) {
    const word = words[index];
    const isOption = !optionsEnded && word.value.startsWith('-') && word.value.length > 1;
    if (!optionsEnded && word.value === '--') {
      optionsEnded = true;
    } else if (isOption && lookups?.has(word.value)) {
      return { index: -1, steps };
    } else if (isOption) {
      // `--chdir=dir` carries its value; `-C dir` and `--chdir dir` take the next word.
      const equals = word.value.startsWith('--') ? word.value.indexOf('=') : -1;
      const name = equals === -1 ? word.value : word.value.slice(0, equals);
      if (chdir?.has(name)) {
        const target =
          equals === -1 ? words[index + 1] : { ...word, value: word.value.slice(equals + 1) };
        steps = target && !target.dynamic && steps ? [...steps, target.value] : null;
      }
      if (equals === -1 && values.has(word.value)) index += 1;
    } else if (!(assignments && isAssignment(word))) {
      if (skip === 0) return { index, steps };
      skip -= 1;
    }
  }
  return { index: -1, steps };
}

/**
 * Where later commands run after `words`: `cd` and `pushd` with a plain path move there. Any
 * other directory change – in a subshell, substitution, pipeline or the background, behind
 * `builtin` or `command`, through `eval`, or by a program only known at run time – makes it
 * unknown (null).
 * @param {Word[]} words
 * @param {boolean} scoped
 * @param {string[] | null} location
 * @returns {string[] | null}
 */
function locationAfter(words, scoped, location) {
  const programs = invokedPrograms(words);
  if (programs.length === 0) return location;
  const names = programs.map(({ index }) => programName(words[index]));
  if (names[0] === null || names[0] === 'eval') return null;
  const change = names.findIndex((name) => name !== null && DIRECTORY_CHANGES.has(name));
  if (change === -1) return location;
  if (change > 0) return null;
  const programIndex = programs[0].index;
  const name = names[0];
  const target = words
    .slice(programIndex + 1)
    .find(({ value }) => value !== '--' && !CD_OPTIONS.test(value));
  const followable =
    location !== null &&
    !scoped &&
    name !== 'popd' &&
    target !== undefined &&
    !target.dynamic &&
    target.value !== '-' &&
    !target.value.startsWith('~') &&
    !STACK_ROTATION.test(target.value);
  return followable ? [...location, target.value] : null;
}

/**
 * Command lines a simple command runs besides itself: the script of `sh -c …` (also `su`,
 * `script` and `flock`), the arguments of `eval`, and values assigned to variables or aliases –
 * `CMD='gh pr merge 12'; $CMD` runs what the assignment holds.
 * @param {Word[]} words
 * @returns {string[]}
 */
function nestedScripts(words) {
  /** @type {string[]} */
  const scripts = [];
  const programIndex = programIndexOf(words);
  const prefix = programIndex === -1 ? words : words.slice(0, programIndex);
  const program = programIndex === -1 ? null : programName(words[programIndex]);
  const declared =
    program !== null && DECLARING_BUILTINS.has(program) ? words.slice(programIndex + 1) : [];
  for (const { value } of [...prefix, ...declared]) {
    const equals = value.indexOf('=');
    if (equals > 0) scripts.push(value.slice(equals + 1));
  }
  words.forEach((word, index) => {
    const name = programName(word);
    if (name === 'eval') {
      scripts.push(
        words
          .slice(index + 1)
          .map(({ value }) => value)
          .join(' '),
      );
    }
    if (name !== null && SCRIPT_RUNNERS.has(name)) {
      const option = words.findIndex((other, at) => at > index && SCRIPT_OPTION.test(other.value));
      const script = option === -1 ? undefined : words[option + 1];
      if (script) scripts.push(script.value);
    }
    const packageScript = packageRunnerScript(words, index);
    if (packageScript !== null) scripts.push(packageScript);
  });
  return scripts;
}

/**
 * The shell script of `npx -c '…'`, `npm exec -c '…'`, `pnpm dlx -c '…'` or `pnpm exec -c '…'`
 * started at `words[index]`; null for anything else.
 * @param {Word[]} words
 * @param {number} index
 */
function packageRunnerScript(words, index) {
  const name = programName(words[index]);
  const runner = words[index + 1]?.value ?? '';
  const runsPackages =
    name === 'npx' || ((name === 'npm' || name === 'pnpm') && PACKAGE_RUNNER_COMMANDS.has(runner));
  if (!runsPackages) return null;
  for (let at = index + 1; at < words.length; at += 1) {
    const { value } = words[at];
    if (value.startsWith('--call=')) return value.slice('--call='.length);
    if (PACKAGE_RUNNER_SCRIPT_OPTIONS.has(value)) return words[at + 1]?.value ?? null;
  }
  return null;
}

/**
 * @param {Word[]} args the words after `gh`
 * @param {CommandContext} context
 * @param {'invoked' | 'mentioned' | 'guessed'} position how gh appears: started as a program
 *   (directly or through a wrapper), as an argument of another program, or guessed behind a
 *   program name only known at run time
 * @returns {Concern[]}
 */
function ghConcerns(args, context, position) {
  let start = 0;
  /** @type {string[]} */
  const flags = [];
  while (start < args.length && !args[start].dynamic && args[start].value.startsWith('-')) {
    flags.push(args[start].value);
    start += GH_FLAG_VALUES.has(args[start].value) ? 2 : 1;
  }
  if (position === 'invoked' && flags.some((flag) => !GH_ROOT_FLAGS.has(flag))) {
    return [blocking(REASONS.ghFlagFirst)];
  }
  const [command, subcommand] = args.slice(start);
  if (!command) return [];
  if (command.dynamic) return [blocking(REASONS.ghUnreadable)];
  const name = command.value.toLowerCase();
  if (name === 'alias') return [blocking(REASONS.ghAlias)];
  if (name === 'auth') return authConcerns(args.slice(start + 1));
  if (name === 'config') return configConcerns(args.slice(start + 1));
  if (name === 'api') return apiConcerns(args.slice(start + 1), context);
  if ((name === 'pr' || name === 'issue') && subcommand?.value === 'comment') {
    const edits = args.slice(start + 2).some(({ value }) => COMMENT_EDIT_FLAGS.test(value));
    return edits ? [blocking(REASONS.commentEdit)] : [githubWrite(`\`gh ${name} comment\``)];
  }
  const settings = ghSettingsConcerns(name, subcommand, args.slice(start + 2));
  if (settings.length > 0) return settings;
  const writes = ghWriteConcerns(name, subcommand, args.slice(start + 2));
  if (name === 'pr') return [...writes, ...pullRequestConcerns(subcommand, context)];
  if (writes.length > 0) return writes;
  if (position === 'invoked' && !GH_COMMANDS.has(command.value)) {
    return [
      blocking(
        `\`gh ${command.value}\` is not one of gh's own commands, so it may be an alias or an ` +
          'extension that hides a merge. Run the full gh command instead (for `gh co`: ' +
          '`gh pr checkout`).',
      ),
    ];
  }
  return [];
}

/**
 * A `gh pr`, `gh issue` or `gh label` subcommand that writes to GitHub: every one but the reads
 * (`view`, `list`, …), also one only known at run time. Help writes nothing.
 * @param {string} name the gh command, lower case
 * @param {Word | undefined} subcommand
 * @param {Word[]} rest the words after the subcommand
 * @returns {Concern[]}
 */
function ghWriteConcerns(name, subcommand, rest) {
  const reads = GH_READ_SUBCOMMANDS.get(name);
  if (!reads || !subcommand) return [];
  if (asksForHelp(subcommand, rest)) return [];
  if (!subcommand.dynamic && reads.has(subcommand.value.toLowerCase())) return [];
  return [githubWrite(`\`gh ${name} ${subcommand.dynamic ? '…' : subcommand.value}\``)];
}

/**
 * A gh subcommand that only prints its help: `-h` or `--help` as the subcommand or right after
 * it. Further back the word may be the value of a flag (`--description -h`), which gh takes as
 * that value and runs the command.
 * @param {Word} subcommand
 * @param {Word[]} rest the words after the subcommand
 */
function asksForHelp(subcommand, [next]) {
  if (subcommand.dynamic) return false;
  if (HELP_FLAGS.has(subcommand.value)) return true;
  // A flag in the subcommand's place may take the next word as its value (`--body -h`).
  if (subcommand.value.startsWith('-')) return false;
  return Boolean(next && !next.dynamic && HELP_FLAGS.has(next.value));
}

/**
 * A subcommand of `gh repo`, `gh secret`, `gh workflow`, … that changes settings, access, code
 * that runs or content outside issues and pull requests: every one but the reads, also one only
 * known at run time. Help changes nothing; a command without a subcommand only prints its help.
 * @param {string} name the gh command, lower case
 * @param {Word | undefined} subcommand
 * @param {Word[]} rest the words after the subcommand
 * @returns {Concern[]}
 */
function ghSettingsConcerns(name, subcommand, rest) {
  const reads = GH_SETTINGS_READ_SUBCOMMANDS.get(name);
  if (!reads || !subcommand) return [];
  if (asksForHelp(subcommand, rest)) return [];
  const sub = subcommand.dynamic ? null : subcommand.value.toLowerCase();
  if (sub !== null && reads.has(sub)) return [];
  // Re-running a CI run starts nothing new, but it still writes as the session's login.
  if (name === 'run' && sub === 'rerun') return [githubWrite('`gh run rerun`')];
  return [blocking(REASONS.settingsWrite)];
}

/**
 * `gh auth` prints the token with `token`, `git-credential` and `status --show-token`.
 * @param {Word[]} args the words after `gh auth`
 * @returns {Concern[]}
 */
function authConcerns(args) {
  const [subcommand] = args;
  if (!subcommand) return [];
  if (subcommand.dynamic) return [blocking(REASONS.ghUnreadable)];
  if (args.some(({ value }) => value === 'token' || value === 'git-credential')) {
    return [blocking(REASONS.credential)];
  }
  const showsToken =
    subcommand.value === 'status' &&
    args.slice(1).some((word) => word.dynamic || SHOW_TOKEN.test(word.value));
  return showsToken ? [blocking(REASONS.credential)] : [];
}

/**
 * `gh config get oauth_token` prints the token.
 * @param {Word[]} args the words after `gh config`
 * @returns {Concern[]}
 */
function configConcerns(args) {
  const [subcommand] = args;
  if (!subcommand) return [];
  if (subcommand.dynamic) return [blocking(REASONS.ghUnreadable)];
  const readsToken =
    subcommand.value === 'get' &&
    args.slice(1).some((word) => word.dynamic || word.value.toLowerCase() === 'oauth_token');
  return readsToken ? [blocking(REASONS.credential)] : [];
}

/**
 * @param {Word | undefined} subcommand
 * @param {CommandContext} context
 * @returns {Concern[]}
 */
function pullRequestConcerns(subcommand, { command, subagent }) {
  if (!subcommand) return [];
  const flagFirst = subcommand.value.startsWith('-') && !HELP_FLAGS.has(subcommand.value);
  if (subcommand.dynamic || flagFirst) return [blocking(REASONS.ghPullRequestUnreadable)];
  if (subcommand.value.toLowerCase() !== 'merge') return [];
  if (subagent) return [blocking(REASONS.subagentMerge)];
  const match = MERGE_FORM.exec(command.trim());
  if (!match) return [blocking(REASONS.mergeForm)];
  return [{ kind: 'merge', pullNumber: Number(match[1]), headSha: match[2] }];
}

/**
 * A merge through the REST endpoint passes on to the checks only in exactly
 * {@link API_MERGE_FORM}, as the whole command, from the main session.
 * @param {CommandContext} context
 * @returns {Concern[]}
 */
function apiMergeConcerns({ command, subagent }) {
  if (subagent) return [blocking(REASONS.subagentMerge)];
  const match = API_MERGE_FORM.exec(command.trim());
  if (!match) return [blocking(REASONS.apiMerge)];
  const [, owner, repo, pullNumber, sha] = match;
  return [{ kind: 'api-merge', owner, repo, pullNumber: Number(pullNumber), sha }];
}

/**
 * @param {Word[]} args the words after `gh api`
 * @param {CommandContext} context
 * @returns {Concern[]}
 */
function apiConcerns(args, context) {
  const call = readApiCall(args);
  if (!call.endpoint) return [];
  if (call.endpoint.dynamic) return [blocking(REASONS.apiUnreadable)];
  // GitHub decodes the path and resolves `.` before routing (`pulls/7/m%65rge` merges), so a path
  // the rules below cannot read as written is blocked instead of normalised.
  const path = call.endpoint.value.replace(/[?#].*$/s, '');
  const segments = path.split('/');
  if (/[%;\\]/.test(path) || segments.some((part) => part === '.' || part === '..')) {
    return [blocking(REASONS.apiPathUnreadable)];
  }
  // gh fills its placeholders into the whole endpoint and every `-F` value after this check,
  // unescaped and from values it does not validate (`GH_REPO`, the remote, the branch name).
  const typedFields = call.typedFields.map(({ value }) => value);
  if ([call.endpoint.value, ...typedFields].some((value) => GH_PLACEHOLDER.test(value))) {
    return [blocking(REASONS.apiPlaceholder)];
  }
  // `/graphql/` and `graphql?x` reach the same endpoint as `graphql`.
  const endpoint = call.endpoint.value
    .toLowerCase()
    .replace(/[?#].*$/s, '')
    .replace(/^\/+|\/+$/g, '');
  // GitHub reads `a//b` like `a/b`.
  const review = REVIEW_ENDPOINT.test(endpoint.replace(/\/{2,}/g, '/')) && isApiWrite(call);
  const query = review ? decodedQuery(call.endpoint.value) : '';
  const queryUnreadable = query === null;
  const queryApproves = query !== null && QUERY_APPROVE.test(query);
  return [
    ...apiFileConcerns(call, context, review),
    ...(review ? reviewEventConcerns(call) : []),
    ...(queryApproves ? [blocking(REASONS.approve)] : []),
    ...(queryUnreadable ? [blocking(REASONS.reviewEventUnreadable)] : []),
    ...apiEndpointConcerns(call, endpoint, context),
  ];
}

/**
 * The endpoint with percent-escapes and `+` decoded (`%41PPROVE`, `%65vent`), or null when it does
 * not decode – then the guard cannot read what the query sends.
 * @param {string} endpoint
 * @returns {string | null}
 */
function decodedQuery(endpoint) {
  try {
    return decodeURIComponent(endpoint.replaceAll('+', ' '));
  } catch {
    return null;
  }
}

/** GraphQL line terminators: they end a comment and a single-line string. */
const GRAPHQL_LINE_END = /[\n\r]/;

/**
 * A GraphQL document without its string literals (`"…"`, `"""…"""`), the way GitHub's lexer
 * reads them (`\"""` inside a block string, `\r` ending a line), so text in a body is not read as
 * a token. Comments stay: a word there blocks, which errs on the safe side, and a quote inside a
 * comment starts no string. `unreadable` is set when a string does not end where valid GraphQL
 * would: then the guard cannot be sure where the strings are.
 * @param {string} text
 * @returns {{ text: string, unreadable: boolean }}
 */
function withoutGraphqlStrings(text) {
  let out = '';
  let index = 0;
  let unreadable = false;
  while (index < text.length) {
    if (text.startsWith('"""', index)) {
      index += 3;
      while (index < text.length && !text.startsWith('"""', index)) {
        index += text.startsWith('\\"""', index) ? 4 : 1;
      }
      if (index >= text.length) unreadable = true;
      index += 3;
      out += ' ';
    } else if (text[index] === '"') {
      index += 1;
      while (index < text.length && text[index] !== '"' && !GRAPHQL_LINE_END.test(text[index])) {
        index += text[index] === '\\' ? 2 : 1;
      }
      if (index >= text.length || text[index] !== '"') unreadable = true;
      index += 1;
      out += ' ';
    } else if (text[index] === '#') {
      let stop = index;
      while (stop < text.length && !GRAPHQL_LINE_END.test(text[stop])) stop += 1;
      out += text.slice(index, stop);
      index = stop;
    } else {
      out += text[index];
      index += 1;
    }
  }
  return { text: out, unreadable };
}

/**
 * The files gh reads into the request (`-F key=@path`, `--input path`): each must be a file the
 * merge guard can check, so a local secret cannot end up in a GitHub write.
 * @param {ApiCall} call
 * @param {CommandContext} context
 * @param {boolean} review the call writes a pull-request review
 * @returns {Concern[]}
 */
function apiFileConcerns(call, { location }, review) {
  if (call.hasInput && !call.input) return [blocking(REASONS.apiFileUnreadable)];
  return call.files.map((file) => {
    if (file.dynamic || file.value === '') return blocking(REASONS.apiFileUnreadable);
    if (file.value === '-') return blocking(REASONS.apiFileStdin);
    const reviewBody = review && file === call.input;
    return { kind: 'api-file', path: file.value, location, reviewBody };
  });
}

/**
 * A review written with an `event` field passes only when the event is not `APPROVE`.
 * @param {ApiCall} call
 * @returns {Concern[]}
 */
function reviewEventConcerns({ fields }) {
  const events = fields.filter(({ value }) => /^event=/i.test(value));
  for (const { value, dynamic } of events) {
    const event = value.slice('event='.length).trim();
    if (dynamic || event.startsWith('@')) return [blocking(REASONS.reviewEventUnreadable)];
    if (event.toUpperCase() === APPROVE) return [blocking(REASONS.approve)];
  }
  return [];
}

/**
 * @param {ApiCall} call
 * @param {string} endpoint lower case, without query and outer slashes
 * @param {CommandContext} context
 * @returns {Concern[]}
 */
function apiEndpointConcerns(call, endpoint, context) {
  if (API_MERGE_ENDPOINT.test(endpoint)) return apiMergeConcerns(context);
  if (endpoint.includes('merge')) return [blocking(REASONS.apiMerge)];
  if (endpoint === 'graphql' || endpoint.endsWith('/graphql')) {
    // A query string could carry a second query or variables that the guard does not read.
    if (/[?#]/.test(call.endpoint.value)) return [blocking(REASONS.graphqlUnreadable)];
    return graphqlConcerns(call);
  }
  if (isApiWrite(call) && BRANCH_WRITE_ENDPOINT.test(endpoint)) {
    return [blocking(REASONS.apiBranchWrite)];
  }
  if (COMMENT_ENDPOINT.test(endpoint) && editsInPlace(call)) {
    return [blocking(REASONS.commentEdit)];
  }
  if (!isApiWrite(call)) return [];
  // HEAD reads like GET. A full URL names the same endpoint after its host; GitHub reads `a//b`
  // like `a/b`.
  if (!call.method?.dynamic && call.method?.value.toUpperCase() === 'HEAD') return [];
  const path = endpoint.replace(/^https?:\/\/[^/]+\//i, '').replace(/\/{2,}/g, '/');
  if (!API_WRITE_ALLOWED.test(path)) return [blocking(REASONS.settingsWrite)];
  return [githubWrite('`gh api` with a method other than GET')];
}

/**
 * A method that changes what is there: PATCH, PUT, DELETE or one only known at run time. Without
 * `--method` gh sends GET or POST, which read or add.
 * @param {ApiCall} call
 */
function editsInPlace({ method }) {
  if (!method) return false;
  return method.dynamic || !READ_OR_ADD_METHODS.has(method.value.toUpperCase());
}

/**
 * Only the `query` field names the operation; the other fields are its variables.
 * @param {ApiCall} call
 * @returns {Concern[]}
 */
function graphqlConcerns({ fields, hasInput }) {
  // gh sends the last of repeated fields (and `-F` after `-f`), so two queries are unreadable.
  const queries = fields.filter(({ value }) => value.startsWith('query='));
  const [query] = queries;
  const unreadable = hasInput || queries.length !== 1 || query.dynamic;
  if (unreadable || query.value.startsWith('query=@')) {
    return [blocking(REASONS.graphqlUnreadable)];
  }
  const text = query.value.toLowerCase();
  if (!/\bmutation\b/.test(text)) return [];
  if (GRAPHQL_BRANCH_WRITE.test(text)) return [blocking(REASONS.graphqlBranchWrite)];
  if (GRAPHQL_COMMENT_EDIT.test(text)) return [blocking(REASONS.commentEdit)];
  if (GRAPHQL_REVIEW.test(text)) {
    // The event may sit in the query or in a variable (`-f event=APPROVE`).
    const variableApproves = fields.some(({ value }) => /^[^=]*=\s*approve\s*$/i.test(value));
    // `APPROVE` as a token anywhere outside strings: `event: APPROVE`, `event:,APPROVE`, a
    // comment in between, or a variable default (`$e: PullRequestReviewEvent = APPROVE`).
    const document = withoutGraphqlStrings(text);
    if (/\bapprove\b/.test(document.text) || variableApproves) {
      return [blocking(REASONS.approve)];
    }
    const unreadable =
      document.unreadable || fields.some(({ value, dynamic }) => dynamic || /^[^=]*=@/.test(value));
    if (unreadable) return [blocking(REASONS.reviewEventUnreadable)];
  }
  const document = withoutGraphqlStrings(text);
  // GraphQL ignores commas and comments between tokens: `updateRepository,(` or a comment and a
  // line break before `(` still call the mutation.
  const tokens = document.text.replace(/#[^\n\r]*/g, ' ').replace(/,/g, ' ');
  const settings = [...tokens.matchAll(GRAPHQL_FIELD_WITH_ARGUMENTS)].some(([, field]) =>
    GRAPHQL_SETTINGS_WRITE.test(field),
  );
  if (settings || document.unreadable) return [blocking(REASONS.settingsWrite)];
  return [githubWrite('a GraphQL mutation through `gh api`')];
}

/**
 * @typedef {{
 *   endpoint?: Word,
 *   method?: Word,
 *   fields: Word[],
 *   hasInput: boolean,
 *   input?: Word,
 *   typedFields: Word[],
 *   files: Word[],
 * }} ApiCall `files`: the paths gh reads into the request (`-F key=@path`, `--input path`);
 *   `input` is the `--input` one.
 */

/**
 * The parts of a `gh api` call the guard looks at.
 * @param {Word[]} args
 * @returns {ApiCall}
 */
function readApiCall(args) {
  /** @type {ApiCall} */
  const call = { fields: [], typedFields: [], hasInput: false, files: [] };
  for (let index = 0; index < args.length; index += 1) {
    const word = args[index];
    const flag = apiFlag(word);
    if (!flag) {
      call.endpoint ??= word;
      continue;
    }
    let value = flag.value;
    if (!value && API_VALUE_FLAGS.has(flag.name)) {
      index += 1;
      value = args[index];
    }
    if (flag.name === '-X' || flag.name === '--method') call.method = value;
    if (API_FIELD_FLAGS.has(flag.name) && value) call.fields.push(value);
    if (API_TYPED_FIELD_FLAGS.has(flag.name) && value) {
      call.typedFields.push(value);
      const file = FIELD_FILE.exec(value.value);
      if (file) call.files.push({ value: file[1], dynamic: value.dynamic });
    }
    if (flag.name === '--input') {
      call.hasInput = true;
      call.input = value;
      if (value) call.files.push(value);
    }
  }
  return call;
}

/**
 * A `gh api` flag with its attached value: `--field=a=b`, `-XPUT`.
 * @param {Word} word
 * @returns {{ name: string, value?: Word } | null}
 */
function apiFlag({ value, dynamic }) {
  if (!value.startsWith('-') || value === '-') return null;
  if (value.startsWith('--')) {
    const equals = value.indexOf('=');
    if (equals === -1) return { name: value };
    return { name: value.slice(0, equals), value: { value: value.slice(equals + 1), dynamic } };
  }
  // gh splits combined short flags like `-iXDELETE` or `-if a=b`: on/off flags first, then at
  // most one flag whose value is the rest of the word or the next word.
  let position = 1;
  while (position < value.length - 1 && API_SWITCH_FLAGS.has(`-${value[position]}`)) {
    position += 1;
  }
  const name = `-${value[position]}`;
  const rest = value.slice(position + 1);
  const attached = rest.length > 0 && API_VALUE_FLAGS.has(name);
  return attached ? { name, value: { value: rest, dynamic } } : { name };
}

/**
 * gh sends GET, unless `--method` says otherwise or fields or `--input` add a body (then POST).
 * @param {ApiCall} call
 */
function isApiWrite({ method, fields, hasInput }) {
  if (method) return method.dynamic || method.value.toUpperCase() !== 'GET';
  return fields.length > 0 || hasInput;
}

/**
 * @param {Word[]} args the words after `git`
 * @param {CommandContext & { viaXargs: boolean }} context
 * @returns {Concern[]}
 */
function gitConcerns(args, { location: start, gitEnvironment, viaXargs }) {
  /** @type {string[] | null} */
  let location = gitEnvironment ? null : start;
  let index = 0;
  for (; index < args.length && args[index].value.startsWith('-'); index += 1) {
    const { value } = args[index];
    const next = args[index + 1];
    const setting = configSetting(value, next);
    if (setting !== null && /^(?:alias\.|\$)/i.test(setting)) {
      return [blocking(REASONS.gitInlineAlias)];
    }
    if (setting !== null || GIT_LOCATION_OPTION.test(value)) location = null;
    if (value === '-C') {
      location = next && !next.dynamic && location ? [...location, next.value] : null;
    }
    if (GIT_VALUE_OPTIONS.has(value)) index += 1;
  }
  const subcommand = args[index];
  if (!subcommand) return [];
  if (subcommand.dynamic) return [blocking(REASONS.gitUnreadable)];
  const name = subcommand.value.toLowerCase();
  const rest = args.slice(index + 1);
  if (name === 'send-pack') return [blocking(REASONS.sendPack)];
  if (name === 'credential' || name.startsWith('credential-')) {
    return [blocking(REASONS.credential)];
  }
  const subtreePush = name === 'subtree' && rest[0]?.value === 'push';
  if (name !== 'push' && !subtreePush) return [];
  if (viaXargs) return [blocking(REASONS.pushUnreadable)];
  return subtreePush ? subtreePushConcerns(rest.slice(1)) : pushConcerns(rest, location);
}

/**
 * The setting of `-c <setting>`, `--config-env <setting>` or `--config-env=<setting>`; null for
 * any other option.
 * @param {string} value
 * @param {Word | undefined} next
 */
function configSetting(value, next) {
  if (value === '-c' || value === '--config-env') return next?.value ?? '';
  return value.startsWith('--config-env=') ? value.slice('--config-env='.length) : null;
}

/**
 * Every argument that is not an option is read as a refspec, the remote included: a remote
 * named `main` is a false alarm the guard accepts. With no refspec after the remote, or `HEAD` as
 * the destination, git pushes the current branch – that needs a look at the checkout. Help and a
 * dry run (the last of `-n`, `--dry-run` and `--no-dry-run` wins) push nothing and pass.
 * @param {Word[]} args the words after `git push`
 * @param {string[] | null} location
 * @returns {Concern[]}
 */
function pushConcerns(args, location) {
  /** @type {string[]} */
  const positionals = [];
  let optionsEnded = false;
  let dryRun = false;
  let unreadable = false;
  let everyBranch = false;
  for (let index = 0; index < args.length; index += 1) {
    const { value, dynamic } = args[index];
    if (dynamic) {
      unreadable = true;
    } else if (!optionsEnded && value === '--') {
      optionsEnded = true;
    } else if (!optionsEnded && value.startsWith('-')) {
      if (HELP_FLAGS.has(value)) return [];
      if (value === '--dry-run' || DRY_RUN_GROUP.test(value)) dryRun = true;
      if (value === '--no-dry-run') dryRun = false;
      everyBranch ||= PUSH_EVERY_BRANCH.has(value);
      if (PUSH_VALUE_OPTIONS.has(value)) index += 1;
    } else {
      positionals.push(value);
    }
  }
  if (dryRun) return [];
  if (unreadable) return [blocking(REASONS.pushUnreadable)];
  if (everyBranch) return [blocking(REASONS.pushEveryBranch)];
  const blocked = destinationBlock(positionals);
  if (blocked) return [blocked];
  const pushesCurrentBranch =
    positionals.length < 2 ||
    positionals.slice(1).some((refspec) => /^(?:head|@)$/i.test(refspecDestination(refspec)));
  const write = githubWrite('`git push`');
  return pushesCurrentBranch ? [write, { kind: 'push-of-current-branch', location }] : [write];
}

/**
 * `git subtree push --prefix=<dir> <repository> <branch>` pushes to `<branch>` on the remote.
 * @param {Word[]} args the words after `git subtree push`
 * @returns {Concern[]}
 */
function subtreePushConcerns(args) {
  /** @type {string[]} */
  const positionals = [];
  for (let index = 0; index < args.length; index += 1) {
    const { value, dynamic } = args[index];
    if (dynamic) return [blocking(REASONS.pushUnreadable)];
    if (!value.startsWith('-')) {
      positionals.push(value);
    } else if (SUBTREE_VALUE_OPTIONS.has(value)) {
      index += 1;
    }
  }
  const blocked = destinationBlock(positionals);
  return blocked ? [blocked] : [githubWrite('`git subtree push`')];
}

/**
 * The block for refspecs that push to main, to every branch or to a pattern; null otherwise.
 * @param {string[]} refspecs
 * @returns {Concern | null}
 */
function destinationBlock(refspecs) {
  const destinations = refspecs.map(refspecDestination);
  if (destinations.some(isMain)) return blocking(REASONS.pushToMain);
  if (destinations.some((destination) => destination === '')) {
    return blocking(REASONS.pushEveryBranch);
  }
  if (destinations.some((destination) => destination.includes('*'))) {
    return blocking(REASONS.pushPattern);
  }
  return null;
}

/**
 * The branch a refspec pushes to: `+HEAD:refs/heads/main` and `HEAD:heads/main` → `main`,
 * `:main` (delete) → `main`, `feature` → `feature`, and `:` (every matching branch) → empty.
 * @param {string} refspec
 */
function refspecDestination(refspec) {
  const spec = refspec.startsWith('+') ? refspec.slice(1) : refspec;
  const colon = spec.indexOf(':');
  const destination = colon === -1 ? spec : spec.slice(colon + 1) || spec.slice(0, colon);
  return destination.replace(/^(?:refs\/)?heads\//i, '');
}

/**
 * @param {Extract<Concern, { kind: 'merge' }>} merge
 * @param {Call} call
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function mergeVerdict(merge, call, deps) {
  const pr = `PR #${merge.pullNumber}`;
  if (call.host !== null) {
    return deny(
      `the merge would run on the attached machine "${call.host}", where the merge guard ` +
        "cannot check it. Merge only in this session's own checkout.",
    );
  }
  if (call.cwd === null) return deny('the hook input has no working directory.');
  const override = REPO_OVERRIDES.find((name) => deps.env[name]);
  if (override) {
    return deny(
      `${override} is set, so gh may merge in another repository than this checkout's. Merge ` +
        `without ${override} set.`,
    );
  }
  try {
    return checkedMerge(merge, call.cwd, deps);
  } catch (error) {
    return checkFailed(pr, error, 'the network, `gh auth status` and `origin`');
  }
}

/**
 * The checks of `gh pr merge` that need git and gh. Errors propagate: the caller blocks on them.
 * @param {Extract<Concern, { kind: 'merge' }>} merge
 * @param {string} cwd
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function checkedMerge({ pullNumber, headSha }, cwd, deps) {
  const pr = `PR #${pullNumber}`;
  const origin = deps.originRepo(deps.projectDir);
  if (!origin) return deny(noOriginReason(deps.projectDir));
  const here = deps.originRepo(cwd);
  if (!here || !sameRepo(here, origin)) {
    return deny(
      `this directory is a checkout of ${repoName(here)}, not of ${repoName(origin)}. Agents ` +
        "merge only in the main checkout's repository; run the merge from there or a worktree of it.",
    );
  }

  const refs = deps.fetchForMergeGuard(deps.projectDir, pullNumber);
  const guardFiles = guardFilesVerdict(refs.main, deps);
  if (!guardFiles.allow) return guardFiles;

  const info = deps.pullRequestInfo(cwd, pullNumber);
  const expectedUrl = `https://github.com/${origin.owner}/${origin.repo}/pull/${pullNumber}`;
  if (info.url.toLowerCase() !== expectedUrl.toLowerCase()) {
    return deny(
      `gh resolves ${pr} to ${info.url}, not to ${expectedUrl}: a default repository ` +
        '(`gh repo set-default`) or another remote points elsewhere. Run ' +
        '`gh repo set-default --view` and fix it, or leave the PR for the founder.',
    );
  }
  if (info.isCrossRepository) {
    return deny(
      `${pr} comes from a fork. Agents never merge PRs from forks; leave it for the founder.`,
    );
  }
  if (info.baseRefName !== MAIN) {
    return deny(`${pr} targets ${info.baseRefName}, not main. Agents merge only into main.`);
  }
  if (info.headRefOid !== refs.head) {
    return deny(
      `GitHub reports head ${info.headRefOid} for ${pr}, but the fetched head is ${refs.head}: ` +
        'the PR changed while the merge guard checked it. Try again.',
    );
  }
  if (headSha !== refs.head) {
    return deny(
      `the head of ${pr} is ${refs.head}, not ${headSha} from --match-head-commit: the PR ` +
        'changed after you checked it. Check the new commits (CI, reviews) first; merge only that ' +
        'head, with --match-head-commit set to it.',
    );
  }
  return founderGateVerdict(pullNumber, refs, deps, { headCheckedByGitHub: true });
}

/**
 * A merge through the GitHub MCP tool `merge_pull_request`, the way cloud sessions merge: only in
 * a cloud session, only a squash merge from the main session, of a PR of the main checkout's
 * `origin` whose head is the tip of an agent branch (`claude/…`). The tool takes no expected
 * head; a `sha` in its input, if any, must be the fetched head. So it never merges a PR that
 * changes `docs/specs/`: that one merges only through the `gh api` form ({@link apiMergeVerdict}).
 * @param {Record<string, unknown>} toolInput
 * @param {Call} call
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function mcpMergeVerdict(toolInput, call, deps) {
  if (call.subagent) return deny(REASONS.subagentMerge);
  if (deps.env.CLAUDE_CODE_REMOTE !== 'true') return deny(REASONS.mcpLocalSession);
  if (toolInput.merge_method !== SQUASH) return deny(REASONS.mcpSquashOnly);
  try {
    return checkedMcpMerge(toolInput, deps, { headCheckedByGitHub: false });
  } catch (error) {
    return checkFailed(`PR #${String(toolInput.pullNumber)}`, error, 'the network and `origin`');
  }
}

/**
 * A merge through `gh api` on the REST merge endpoint, the way cloud sessions merge without the
 * GitHub MCP tools, and the only way any cloud session merges a PR that changes `docs/specs/`:
 * only in a cloud session and in the session's own environment, with the same checks as
 * {@link mcpMergeVerdict}. The form always names the expected head (`sha`), which GitHub checks
 * again when it merges.
 * @param {Extract<Concern, { kind: 'api-merge' }>} merge
 * @param {Call} call
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function apiMergeVerdict(merge, call, deps) {
  if (deps.env.CLAUDE_CODE_REMOTE !== 'true') return deny(REASONS.apiMergeLocalSession);
  if (call.host !== null) {
    return deny(
      `the merge would run on the attached machine "${call.host}", where the merge guard ` +
        "cannot check it. Merge only from this session's own environment.",
    );
  }
  const override = REPO_OVERRIDES.find((name) => deps.env[name]);
  if (override) {
    return deny(
      `${override} is set, so gh may reach another repository or host than the one the merge ` +
        `guard checks. Merge without ${override} set.`,
    );
  }
  try {
    return checkedMcpMerge(merge, deps, { headCheckedByGitHub: true });
  } catch (error) {
    return checkFailed(`PR #${merge.pullNumber}`, error, 'the network and `origin`');
  }
}

/**
 * A file gh reads into a request passes only when it lies, after following links, inside the main
 * checkout or a temporary directory, and is no secret file ({@link SECRET_FILE}: `.env…`, `.git`,
 * keys, local settings). A review body given with `--input` must also be JSON whose `event` is
 * not `APPROVE`. A directory this machine does not have allows nothing; a file copied there
 * beforehand, or swapped between this check and gh's read, is not caught.
 * @param {Extract<Concern, { kind: 'api-file' }>} file
 * @param {Call} call
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function apiFileVerdict({ path, location, reviewBody }, call, deps) {
  if (call.host !== null) {
    return deny(
      `gh would read \`${path}\` on the attached machine "${call.host}", which the merge guard ` +
        "cannot see. Run gh in this session's own environment.",
    );
  }
  const absolute = isAbsolute(path);
  if (!absolute && (location === null || call.cwd === null)) {
    return deny(
      `the merge guard cannot tell which file \`${path}\` is: the command changes directory in ` +
        'a way it cannot follow. Pass an absolute path.',
    );
  }
  /** @type {string} */
  let real;
  /** @type {string[]} */
  const roots = [];
  for (const root of [deps.projectDir, ...deps.tempDirs]) {
    try {
      roots.push(deps.realPath(root));
    } catch {
      // A directory this machine does not have (`/tmp` on Windows) allows nothing.
    }
  }
  try {
    // `cd` follows the logical path, the file is opened from the physical one: resolve the
    // directory, then follow the links of the path as given. `path.resolve` would collapse `..`
    // before the links (`link/../x`) and check another file than the one gh opens.
    const target = absolute
      ? path
      : `${deps.realPath((location ?? []).reduce((dir, step) => resolve(dir, step), call.cwd ?? sep))}${sep}${path}`;
    real = existingOrNewFile(target, reviewBody, deps);
  } catch (error) {
    return deny(
      `gh would send the file \`${path}\`, which the merge guard cannot find (${firstLine(error)}). ` +
        'Check the path.',
    );
  }
  const inside = roots.some((root) => real === root || real.startsWith(`${root}${sep}`));
  if (!inside || SECRET_FILE.test(real.replaceAll('\\', '/'))) {
    return deny(
      `gh would send the file \`${path}\` (${real}) to GitHub. Agents send only files from the ` +
        'repository or a temporary directory such as the session scratchpad, never `.env` files, ' +
        'keys, `.git` or files elsewhere – those can hold credentials. Write the body to a file ' +
        'in the scratchpad first.',
    );
  }
  if (!reviewBody) return ALLOW;
  try {
    const body = JSON.parse(deps.readTextFile(real));
    const event = typeof body === 'object' && body !== null ? body.event : undefined;
    if (event !== undefined && typeof event !== 'string') {
      return deny(REASONS.reviewEventUnreadable);
    }
    return event?.trim().toUpperCase() === APPROVE ? deny(REASONS.approve) : ALLOW;
  } catch (error) {
    return deny(
      `the review body \`${path}\` is not JSON the merge guard can read (${firstLine(error)}), so ` +
        'it cannot tell whether it approves. Pass a JSON file with `"event": "COMMENT"`.',
    );
  }
}

/**
 * The real path of `target`. A file that does not exist yet – written earlier in the same
 * command, as in `printf … > /tmp/x.md; gh api … -F body=@/tmp/x.md` – is judged by its real
 * directory and its name. A review body must exist: the guard has to read it. Throws when
 * neither the file nor its directory can be found.
 * @param {string} target
 * @param {boolean} mustExist
 * @param {GuardDeps} deps
 */
function existingOrNewFile(target, mustExist, deps) {
  try {
    return deps.realPath(target);
  } catch (error) {
    const name = basename(target);
    // Only a name that does not exist at all: a dangling link or a loop is not a new file.
    const unusable = mustExist || name === '' || name === '.' || name === '..';
    if (unusable || !deps.isMissing(target)) throw error;
    return `${deps.realPath(dirname(target))}${sep}${name}`;
  }
}

/**
 * The checks of an MCP or `gh api` merge that need git. Errors propagate: the caller blocks on
 * them.
 * @param {Record<string, unknown>} toolInput
 * @param {GuardDeps} deps
 * @param {{ headCheckedByGitHub: boolean }} merge whether GitHub itself refuses the merge when the
 *   head moved: true for the `gh api` form with `sha`, false for the MCP tool, which does not
 *   pass an expected head on
 * @returns {Verdict}
 */
function checkedMcpMerge({ owner, repo, pullNumber, sha }, deps, merge) {
  const origin = deps.originRepo(deps.projectDir);
  if (!origin) return deny(noOriginReason(deps.projectDir));
  const named = typeof owner === 'string' && typeof repo === 'string' ? { owner, repo } : null;
  if (!named || !sameRepo(named, origin)) {
    return deny(
      `the merge is for a pull request of ${named ? repoName(named) : 'an unnamed repository'}, ` +
        `not of ${repoName(origin)}, the repository of the main checkout's \`origin\`. Agents ` +
        'merge only pull requests of that repository: set `owner` and `repo` to it.',
    );
  }
  if (typeof pullNumber !== 'number' || !Number.isSafeInteger(pullNumber) || pullNumber < 1) {
    return deny(REASONS.mcpPullNumber);
  }

  const refs = deps.fetchForMergeGuard(deps.projectDir, pullNumber);
  const guardFiles = guardFilesVerdict(refs.main, deps);
  if (!guardFiles.allow) return guardFiles;
  if (sha !== undefined && sha !== refs.head) {
    return deny(
      `the head of PR #${pullNumber} is ${refs.head}, not ${String(sha)} from \`sha\`: the PR ` +
        'changed after you checked it, or `sha` is not its head. Check the new commits (CI, ' +
        'reviews) first; merge only that head, with `sha` set to it (the MCP tool may also leave ' +
        '`sha` out; the `gh api` form needs it).',
    );
  }
  if (!deps.agentBranchHeads(deps.projectDir).includes(refs.head)) {
    return deny(
      `only PRs from the agents' own \`claude/…\` branches merge: the head of PR #${pullNumber} ` +
        `(${refs.head}) is not the tip of one on origin. Leave the PR for the founder.`,
    );
  }
  return founderGateVerdict(pullNumber, refs, deps, merge);
}

/**
 * Blocks while `.claude/` or `scripts/guard/` in the main checkout differ from `main`: the merge
 * guard that runs may then be a PR's own, not the one on `main`.
 * @param {string} main the fetched `main`
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function guardFilesVerdict(main, deps) {
  const changed = deps.changedGuardFiles(deps.projectDir, main);
  if (changed.length === 0) return ALLOW;
  return deny(
    `.claude/ or scripts/guard/ in the main checkout differ from main (${listItems(changed)}), ` +
      'so the merge guard that runs may not be the one on main. Check the PR branch out in a ' +
      'worktree (`git worktree add`) instead; in the main checkout run ' +
      '`git switch main && git pull --ff-only`, then try again.',
  );
}

/**
 * The founder gate (`gate.mjs`) for what a pull request changes: at least one file, and nothing
 * that only the founder merges in the phase. Files are read at the merge base and the head – the
 * change a squash merge applies to `main`. A founder finding denies at once, without network
 * reads; a scope change in a spec is such a finding (ADR-0033), whatever record of founder
 * decisions the PR carries. Only a PR without one that changes `docs/specs/` is checked on GitHub
 * (`specPullRequestReason`): binding lines and `idea` issues. Such
 * a PR merges only in a form whose expected head GitHub checks (`--match-head-commit`, the
 * `gh api` form with `sha`): the spec checked must be the spec merged. The MCP tool passes no
 * expected head on, so it never merges a spec PR.
 * @param {number} pullNumber
 * @param {{ main: string, head: string }} refs the fetched `main` and PR head
 * @param {GuardDeps} deps
 * @param {{ headCheckedByGitHub: boolean }} merge whether GitHub refuses the merge if the head
 *   moved after the check
 * @returns {Verdict}
 */
function founderGateVerdict(pullNumber, { main, head }, deps, { headCheckedByGitHub }) {
  const pr = `PR #${pullNumber}`;
  const { projectDir, fileAt } = deps;
  const files = deps.pullRequestFiles(projectDir, main, head);
  if (files.length === 0) {
    return deny(`git lists no changed files for ${pr}, so the merge guard cannot check it.`);
  }
  const base = deps.mergeBase(projectDir, main, head);
  /** @param {string} path */
  const read = (path) => ({
    before: fileAt(projectDir, base, path),
    after: fileAt(projectDir, head, path),
  });
  const { founder, scope } = founderGateSplit(files, read, deps.phase ?? PHASE);
  // A scope change in a spec is founder (ADR-0033): no record of founder decisions carries it.
  const founderReasons = [...founder, ...scope];
  if (founderReasons.length > 0) {
    return deny(
      `${pr} has changes that only the founder merges: ${listItems(founderReasons, '; ')}. ` +
        "Leave it open and say in the pre-review comment that it waits for the founder's merge.",
    );
  }
  if (!files.some(touchesSpecs)) return ALLOW;
  if (!headCheckedByGitHub) {
    return deny(
      `${pr} changes docs/specs/, and \`merge_pull_request\` does not let GitHub check that the ` +
        'head is still the one the guard checked. Merge a spec PR only with exactly ' +
        `\`gh api -X PUT repos/nordbriselabs/heimro/pulls/${pullNumber}/merge ` +
        `-f merge_method=squash -f sha=${head}\` as a command of its own.`,
    );
  }
  // `scopeChanges: false`: the decision-record check no longer decides a merge (ADR-0033).
  const why = deps.specPullRequestReason(pullNumber, { head, scopeChanges: false });
  if (why === null) return ALLOW;
  return deny(
    `${pr} changes docs/specs/ and only the founder merges it: ${why}. A PR connected to an ` +
      "`idea` issue waits for the founder's merge, and so does one the guard cannot check. " +
      "Leave it open and say in the pre-review comment that it waits for the founder's merge.",
  );
}

/**
 * @param {Extract<Concern, { kind: 'push-of-current-branch' }>} push
 * @param {Call} call
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function currentBranchPushVerdict({ location }, call, deps) {
  if (location === null || call.host !== null || call.cwd === null) {
    return deny(REASONS.pushUnknown);
  }
  const dir = location.reduce((current, path) => resolve(current, path), call.cwd);
  try {
    return deps.pushDestinations(dir).some(isMain) ? deny(REASONS.pushCurrentToMain) : ALLOW;
  } catch (error) {
    return deny(`${REASONS.pushUnknown} (${firstLine(error)})`);
  }
}

/**
 * A call of a GitHub MCP tool that merges or writes files.
 * @param {{ tool: string, toolInput: Record<string, unknown>, call: Call }} request `tool` is the
 *   tool name without its server prefix, lower case
 * @param {GuardDeps} deps
 * @returns {Verdict}
 */
function mcpVerdict({ tool, toolInput, call }, deps) {
  if (tool === MCP_MERGE_TOOL) return mcpMergeVerdict(toolInput, call, deps);
  if (tool === MCP_AUTO_MERGE_TOOL) return deny(REASONS.mcpAutoMerge);
  return mcpFileWriteVerdict(tool, toolInput);
}

/**
 * The MCP file tools (`push_files`, `create_or_update_file`, `delete_file`) pass on a feature
 * branch only.
 * @param {string} tool the tool name without its server prefix, lower case
 * @param {Record<string, unknown>} toolInput
 * @returns {Verdict}
 */
function mcpFileWriteVerdict(tool, toolInput) {
  const { branch } = toolInput;
  if (typeof branch !== 'string' || branch.trim() === '') {
    return deny(
      `${tool} without a branch writes to the repository's default branch, main. Name a ` +
        'feature branch.',
    );
  }
  if (isMain(branch.trim().replace(/^(?:refs\/)?heads\//i, ''))) {
    return deny(
      `${tool} on main writes straight to main. Write to a feature branch and open a pull request.`,
    );
  }
  return ALLOW;
}

/** @param {Word} word */
const isAssignment = (word) => ASSIGNMENT.test(word.value);

/**
 * Index of the program of a simple command, after keywords and variable assignments; -1 if it
 * has none.
 * @param {Word[]} words
 */
const programIndexOf = (words) =>
  words.findIndex((word) => !isAssignment(word) && !(KEYWORDS.has(word.value) && !word.dynamic));

/**
 * The program a word names, as `gh` for `/usr/local/bin/gh` or `gh.exe`; null if it is only known
 * at run time.
 * @param {Word} word
 */
function programName(word) {
  if (word.dynamic) return null;
  const name = word.value.slice(word.value.lastIndexOf('/') + 1).toLowerCase();
  return name.endsWith('.exe') ? name.slice(0, -'.exe'.length) : name;
}

/**
 * @param {Word} word
 * @param {string | null} name
 */
const startsClaudeSession = (word, name) =>
  name === 'claude' ||
  name === 'claude-code' ||
  word.value.toLowerCase().includes('@anthropic-ai/claude-code');

/** @param {string} branch */
const isMain = (branch) => branch.toLowerCase() === MAIN;

/**
 * The attached machine a tool call runs on (`_host`), or null for this one.
 * @param {Record<string, unknown>} toolInput
 */
function attachedHost(toolInput) {
  const host = toolInput._host;
  return host === undefined || host === null || host === '' ? null : String(host);
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
const asRecord = (value) =>
  typeof value === 'object' && value !== null ? /** @type {Record<string, unknown>} */ (value) : {};

/**
 * @param {RepoName} a
 * @param {RepoName} b
 */
const sameRepo = (a, b) =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.repo.toLowerCase() === b.repo.toLowerCase();

/** @param {RepoName | null} repo */
const repoName = (repo) => (repo ? `${repo.owner}/${repo.repo}` : 'no GitHub repository');

/** @param {string} projectDir */
const noOriginReason = (projectDir) =>
  `the main checkout (${projectDir}) has no GitHub \`origin\`.`;

/**
 * The first `LISTED_ITEMS` of `items`, and how many more there are.
 * @param {string[]} items
 * @param {string} [separator]
 */
function listItems(items, separator = ', ') {
  const listed = items.slice(0, LISTED_ITEMS).join(separator);
  const more = items.length - LISTED_ITEMS;
  return more > 0 ? `${listed} and ${more} more` : listed;
}

/** @param {unknown} error */
const firstLine = (error) =>
  error instanceof Error ? error.message.split('\n')[0] : String(error);

/**
 * The block when git or gh failed while the guard checked a merge.
 * @param {string} pr `PR #<n>`
 * @param {unknown} error
 * @param {string} toCheck what the agent should check before trying again
 * @returns {Verdict}
 */
const checkFailed = (pr, error, toCheck) =>
  deny(
    `could not check ${pr} (${firstLine(error)}). The merge guard blocks when in doubt – check ` +
      `${toCheck}, then try again, or leave the PR for the founder.`,
  );

/**
 * @param {string} reason
 * @returns {Concern}
 */
const blocking = (reason) => ({ kind: 'blocked', reason });

/**
 * @param {string} what the command or tool that writes, as the message names it
 * @returns {Concern}
 */
const githubWrite = (what) => ({ kind: 'github-write', what });

/**
 * @param {string} reason
 * @returns {Verdict}
 */
const deny = (reason) => ({ allow: false, reason });
