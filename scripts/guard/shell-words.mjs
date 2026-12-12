// @ts-check
/**
 * Reads a shell command line the way a POSIX shell splits it before running it, for the merge
 * guard (`merge-rules.mjs`): into simple commands, and those into words with quotes and
 * backslashes removed – so `gh pr "mer"ge 5` reads as `gh pr merge 5`.
 *
 * What only exists when the command runs – a variable, a command substitution, arithmetic – the
 * reader cannot know. A word with such a part is marked `dynamic` and keeps that part as written
 * (`$NAME`, `$(…)`). The commands inside `$(…)`, backticks and `<(…)` are returned as commands of
 * their own. Redirection targets and heredoc bodies are skipped: they are files and input data,
 * not words of the command.
 *
 * It is not a full shell parser – no keywords, functions, aliases, `case` patterns or brace
 * expansion – and does not try to be: the merge guard protects against accidents, not against
 * commands built to hide what they do.
 */

/**
 * @typedef {{ value: string, dynamic: boolean }} Word
 * @typedef {{ words: Word[], scoped: boolean }} SimpleCommand `scoped`: it runs in a subshell or
 *   substitution – `( … )`, `$( … )`, backticks, `<( … )`, a pipeline (`a | b`) or the background
 *   (`a &`) – so a `cd` in it does not move the commands after it.
 * @typedef {{ delimiter: string, stripTabs: boolean }} Heredoc
 */

/** Characters that end an unquoted word. */
const WORD_END = new Set([' ', '\t', '\r', '\n', ';', '&', '|', '(', ')', '<', '>']);
/** Characters between words. */
const BLANKS = new Set([' ', '\t', '\r']);
/** Characters that start an operator that ends a simple command. */
const COMMAND_SEPARATORS = new Set([';', '&', '|', '(', ')']);
/** The operators of two characters; every other one is the single character. */
const DOUBLE_OPERATORS = new Set(['&&', '||', '|&', ';;']);
/** Operators that join commands into a pipeline. */
const PIPES = new Set(['|', '|&']);
/** Characters that continue a redirection operator: `>>`, `>&`, `<&`, `&>`, `<<<`, `<>`. */
const REDIRECTION_CHARS = new Set(['<', '>', '&']);
/** Characters a backslash escapes inside double quotes; before any other it stays. */
const ESCAPABLE_IN_DOUBLE_QUOTES = new Set(['$', '`', '"', '\\', '\n']);
/** A word of digits right before `<` or `>` is a file descriptor (`2>&1`), not an argument. */
const FILE_DESCRIPTOR = /^\d+$/;
const NAME_START = /[A-Za-z_]/;
const NAME_CHAR = /[A-Za-z0-9_]/;
/** One-character parameters: `$1`, `$@`, `$?`, … */
const SPECIAL_PARAMETER = /[0-9@*#?$!-]/;

/**
 * The simple commands of `source`, including those nested in command and process substitutions.
 * @param {string} source
 * @returns {SimpleCommand[]}
 */
export function parseCommandLine(source) {
  const reader = new CommandLineReader(source);
  reader.readCommands(false);
  return reader.commands;
}

/** Reads one command line; nested substitutions read on with the same reader. */
class CommandLineReader {
  /** @param {string} source */
  constructor(source) {
    this.source = source;
    this.pos = 0;
    /** How many substitutions the reader is inside. */
    this.depth = 0;
    /** @type {SimpleCommand[]} */
    this.commands = [];
  }

  /**
   * Reads commands until the end or, inside `$(…)` and `<(…)` (`nested`), until the `)` that
   * closes it.
   * @param {boolean} nested
   */
  readCommands(nested) {
    /** @type {Word[]} */
    let words = [];
    /** @type {Heredoc[]} */
    const heredocs = [];
    let openParens = 0;
    // The command being read follows a pipe, so it runs in a subshell.
    let afterPipe = false;
    /** @param {boolean} [subshell] the operator that ends the command starts a subshell */
    const endCommand = (subshell = false) => {
      if (words.length === 0) return;
      const scoped = this.depth > 0 || openParens > 0 || afterPipe || subshell;
      this.commands.push({ words, scoped });
      words = [];
      afterPipe = false;
    };
    while (this.pos < this.source.length) {
      const char = this.source[this.pos];
      if (BLANKS.has(char)) {
        this.pos += 1;
      } else if (char === '#') {
        this.skipComment();
      } else if (char === '\n') {
        this.pos += 1;
        endCommand();
        this.skipHeredocBodies(heredocs.splice(0));
      } else if (char === ')' && nested && openParens === 0) {
        this.pos += 1;
        break;
      } else if (COMMAND_SEPARATORS.has(char) && !this.atAmpersandRedirection()) {
        const operator = this.readOperator();
        endCommand(PIPES.has(operator) || operator === '&');
        afterPipe ||= PIPES.has(operator);
        if (operator === '(') openParens += 1;
        if (operator === ')') openParens = Math.max(0, openParens - 1);
      } else if (REDIRECTION_CHARS.has(char)) {
        const substitution = this.readRedirection(heredocs);
        if (substitution) words.push(substitution);
      } else {
        const word = this.readWord();
        if (!this.isFileDescriptor(word)) words.push(word);
      }
    }
    endCommand();
  }

  /** Reads the operator at the current position: `&&`, `||`, `|&`, `;;` or one character. */
  readOperator() {
    const two = this.source.slice(this.pos, this.pos + 2);
    const operator = DOUBLE_OPERATORS.has(two) ? two : this.source[this.pos];
    this.pos += operator.length;
    return operator;
  }

  /** `&>` and `&>>` redirect; any other `&` separates commands. */
  atAmpersandRedirection() {
    return this.source[this.pos] === '&' && this.source[this.pos + 1] === '>';
  }

  /** @param {Word} word */
  isFileDescriptor(word) {
    const next = this.source[this.pos];
    return !word.dynamic && FILE_DESCRIPTOR.test(word.value) && (next === '<' || next === '>');
  }

  /**
   * Reads a redirection with its target. `<<` and `<<-` register a heredoc, whose body is skipped
   * at the end of the line. `<(…)` and `>(…)` read the commands inside and return a word for the
   * file name they stand for, which is only known at run time.
   * @param {Heredoc[]} heredocs
   * @returns {Word | null}
   */
  readRedirection(heredocs) {
    const start = this.pos;
    const operator = this.source.slice(this.pos, this.pos + 3);
    if (operator.startsWith('<(') || operator.startsWith('>(')) {
      this.pos += 2;
      this.readSubstitution();
      return { value: this.source.slice(start, this.pos), dynamic: true };
    }
    if (operator.startsWith('<<') && !operator.startsWith('<<<')) {
      this.pos += 2;
      const stripTabs = this.source[this.pos] === '-';
      if (stripTabs) this.pos += 1;
      this.skipBlanks();
      heredocs.push({ delimiter: this.readWord().value, stripTabs });
      return null;
    }
    while (REDIRECTION_CHARS.has(this.source[this.pos])) this.pos += 1;
    if (this.source[this.pos] === '|') this.pos += 1; // `>|`
    this.skipBlanks();
    const next = this.source[this.pos];
    if (next !== undefined && !WORD_END.has(next)) this.readWord();
    return null;
  }

  /** @returns {Word} */
  readWord() {
    let value = '';
    let dynamic = false;
    while (this.pos < this.source.length && !WORD_END.has(this.source[this.pos])) {
      const char = this.source[this.pos];
      if (char === '\\') {
        const next = this.source[this.pos + 1];
        this.pos += 2;
        if (next !== undefined && next !== '\n') value += next;
      } else if (char === "'") {
        value += this.readSingleQuoted();
      } else if (char === '"') {
        this.pos += 1;
        const part = this.readDoubleQuoted();
        value += part.value;
        dynamic ||= part.dynamic;
      } else if (char === '$' || char === '`') {
        const part = this.readExpansion(false);
        value += part.value;
        dynamic ||= part.dynamic;
      } else {
        value += char;
        this.pos += 1;
      }
    }
    return { value, dynamic };
  }

  /** Reads `'…'` from its opening quote; the content is literal. */
  readSingleQuoted() {
    const end = this.source.indexOf("'", this.pos + 1);
    const stop = end === -1 ? this.source.length : end;
    const content = this.source.slice(this.pos + 1, stop);
    this.pos = stop + 1;
    return content;
  }

  /**
   * Reads the rest of `"…"`, after its opening quote.
   * @returns {Word}
   */
  readDoubleQuoted() {
    let value = '';
    let dynamic = false;
    while (this.pos < this.source.length && this.source[this.pos] !== '"') {
      const char = this.source[this.pos];
      const next = this.source[this.pos + 1];
      if (char === '\\' && next !== undefined && ESCAPABLE_IN_DOUBLE_QUOTES.has(next)) {
        if (next !== '\n') value += next;
        this.pos += 2;
      } else if (char === '$' || char === '`') {
        const part = this.readExpansion(true);
        value += part.value;
        dynamic ||= part.dynamic;
      } else {
        value += char;
        this.pos += 1;
      }
    }
    this.pos += 1;
    return { value, dynamic };
  }

  /**
   * Reads an expansion starting at `$` or a backtick. Only `$'…'` without escapes and a lone `$`
   * are known before run time; every other expansion is dynamic and keeps its source text.
   * @param {boolean} inDoubleQuotes there, `$'` and `$"` are a plain `$` before a quote
   * @returns {Word}
   */
  readExpansion(inDoubleQuotes) {
    const start = this.pos;
    const char = this.source[this.pos];
    const next = this.source[this.pos + 1] ?? '';
    if (char === '`') {
      this.readBackticks();
    } else if (next === '(' && this.source[this.pos + 2] === '(') {
      this.pos += 1;
      this.skipBalanced('(', ')'); // arithmetic `$((…))`
    } else if (next === '(') {
      this.pos += 2;
      this.readSubstitution();
    } else if (next === '{') {
      this.pos += 1;
      this.skipBalanced('{', '}');
    } else if (next === "'" && !inDoubleQuotes) {
      this.pos += 1;
      return this.readAnsiCQuoted();
    } else if (next === '"' && !inDoubleQuotes) {
      this.pos += 2;
      return this.readDoubleQuoted(); // `$"…"` is a translated `"…"`
    } else if (NAME_START.test(next)) {
      this.pos += 1;
      while (NAME_CHAR.test(this.source[this.pos] ?? '')) this.pos += 1;
    } else if (SPECIAL_PARAMETER.test(next)) {
      this.pos += 2;
    } else {
      this.pos += 1;
      return { value: '$', dynamic: false };
    }
    return { value: this.source.slice(start, this.pos), dynamic: true };
  }

  /**
   * Reads `'…'` after `$`: with a backslash escape inside, the value is left to the shell.
   * @returns {Word}
   */
  readAnsiCQuoted() {
    let end = this.pos + 1;
    while (end < this.source.length && this.source[end] !== "'") {
      end += this.source[end] === '\\' ? 2 : 1;
    }
    const content = this.source.slice(this.pos + 1, Math.min(end, this.source.length));
    this.pos = end + 1;
    return { value: content, dynamic: content.includes('\\') };
  }

  /** Reads `` `…` `` and the commands inside it. */
  readBackticks() {
    let inner = '';
    this.pos += 1;
    while (this.pos < this.source.length && this.source[this.pos] !== '`') {
      const escaped = this.source[this.pos] === '\\' && this.pos + 1 < this.source.length;
      inner += this.source[escaped ? this.pos + 1 : this.pos];
      this.pos += escaped ? 2 : 1;
    }
    this.pos += 1;
    this.commands.push(...parseCommandLine(inner).map((command) => ({ ...command, scoped: true })));
  }

  /** Reads the commands of `$(…)` or `<(…)` after the opening parenthesis. */
  readSubstitution() {
    this.depth += 1;
    this.readCommands(true);
    this.depth -= 1;
  }

  /**
   * Skips from `open` to the `close` that balances it.
   * @param {string} open
   * @param {string} close
   */
  skipBalanced(open, close) {
    let depth = 0;
    do {
      const char = this.source[this.pos];
      if (char === open) depth += 1;
      if (char === close) depth -= 1;
      this.pos += 1;
    } while (depth > 0 && this.pos < this.source.length);
  }

  skipBlanks() {
    while (BLANKS.has(this.source[this.pos])) this.pos += 1;
  }

  /** Skips a `#` comment up to the end of its line. */
  skipComment() {
    const lineEnd = this.source.indexOf('\n', this.pos);
    this.pos = lineEnd === -1 ? this.source.length : lineEnd;
  }

  /**
   * Skips the bodies of the heredocs opened on the line just ended, in order.
   * @param {Heredoc[]} heredocs
   */
  skipHeredocBodies(heredocs) {
    for (const { delimiter, stripTabs } of heredocs) {
      while (this.pos < this.source.length) {
        const lineEnd = this.source.indexOf('\n', this.pos);
        const end = lineEnd === -1 ? this.source.length : lineEnd;
        const line = this.source.slice(this.pos, end);
        this.pos = end + 1;
        if ((stripTabs ? line.replace(/^\t+/, '') : line) === delimiter) break;
      }
    }
  }
}
