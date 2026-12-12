// @ts-check
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCommandLine } from './shell-words.mjs';

/**
 * The commands of `source` as word lists; a dynamic word is prefixed with `~`.
 * @param {string} source
 */
const read = (source) =>
  parseCommandLine(source).map(({ words }) =>
    words.map(({ value, dynamic }) => (dynamic ? `~${value}` : value)),
  );

describe('parseCommandLine', () => {
  it('splits simple commands at separators, newlines and parentheses', () => {
    assert.deepEqual(read('a 1; b && c || d | e |& f & g\nh (i) $((1 + 2))'), [
      ['a', '1'],
      ['b'],
      ['c'],
      ['d'],
      ['e'],
      ['f'],
      ['g'],
      ['h'],
      ['i'],
      ['~$((1 + 2))'],
    ]);
    assert.deepEqual(read('  \t\r\n'), []);
  });

  it('removes quotes and backslashes like the shell', () => {
    assert.deepEqual(read(`gh pr "mer"ge 'pull'\\ 12 m\\erge a\\\nb`), [
      ['gh', 'pr', 'merge', 'pull 12', 'merge', 'ab'],
    ]);
    assert.deepEqual(
      read(String.raw`echo "a\"b\\c\$d\e" "x\
y"`),
      [['echo', 'a"b\\c$d\\e', 'xy']],
    );
    assert.deepEqual(read('echo $\'plain\' $"translated"'), [['echo', 'plain', 'translated']]);
  });

  it('marks words with expansions as dynamic and keeps their text', () => {
    assert.deepEqual(read('echo $NAME ${X:-y} $1 $@ "a $B" "$" $ x$'), [
      ['echo', '~$NAME', '~${X:-y}', '~$1', '~$@', '~a $B', '$', '$', 'x$'],
    ]);
    assert.deepEqual(read(String.raw`echo $'\x6d' "$'a'"`), [['echo', '~\\x6d', "$'a'"]]);
  });

  it('reads the commands inside command and process substitutions', () => {
    assert.deepEqual(read('echo "$(gh pr view 1)" `git push` <(git log) >(cat)'), [
      ['gh', 'pr', 'view', '1'],
      ['git', 'push'],
      ['git', 'log'],
      ['cat'],
      ['echo', '~$(gh pr view 1)', '~`git push`', '~<(git log)', '~>(cat)'],
    ]);
    assert.deepEqual(read('x $(a (b) c) "`d \\`e\\``"'), [
      ['a'],
      ['b'],
      ['c'],
      ['e'],
      ['d', '~`e`'],
      ['x', '~$(a (b) c)', '~`d \\`e\\``'],
    ]);
  });

  it('marks commands in subshells and substitutions as scoped', () => {
    const scoped = parseCommandLine('cd a; (cd b; ls) ; x $(cd c) `cd d` <(cd e); { cd f; }').map(
      ({ words, scoped }) => `${words.map(({ value }) => value).join(' ')}:${scoped}`,
    );
    assert.deepEqual(scoped, [
      'cd a:false',
      'cd b:true',
      'ls:true',
      'cd c:true',
      'cd d:true',
      'cd e:true',
      'x $(cd c) `cd d` <(cd e):false',
      '{ cd f:false',
      '}:false',
    ]);
  });

  it('marks the commands of a pipeline and background commands as scoped', () => {
    const scoped = parseCommandLine('cd a | cat; cd b & cd c && cd d || cd e |& tee |\n cd f').map(
      ({ words, scoped }) => `${words.map(({ value }) => value).join(' ')}:${scoped}`,
    );
    assert.deepEqual(scoped, [
      'cd a:true',
      'cat:true',
      'cd b:true',
      'cd c:false',
      'cd d:false',
      'cd e:true',
      'tee:true',
      'cd f:true',
    ]);
  });

  it('skips redirection targets, file descriptors, comments and heredoc bodies', () => {
    assert.deepEqual(read('a 2>&1 >out <in >>log &>all &>>both 3<>rw >|clobber <<<data b'), [
      ['a', 'b'],
    ]);
    assert.deepEqual(read('a > $(git push) # gh pr merge 1\nb#c'), [
      ['git', 'push'],
      ['a'],
      ['b#c'],
    ]);
    const heredocs = "cat <<EOF <<-'END'\ngit push origin main\nEOF\n\tgh pr merge 1\n\tEND\nb";
    assert.deepEqual(read(heredocs), [['cat'], ['b']]);
    assert.deepEqual(read('cat <<EOF\nnever closed'), [['cat']]);
  });

  it('reads unterminated quotes and substitutions to the end', () => {
    assert.deepEqual(read("echo 'open"), [['echo', 'open']]);
    assert.deepEqual(read('echo "open $X'), [['echo', '~open $X']]);
    assert.deepEqual(read('echo $(gh pr view'), [
      ['gh', 'pr', 'view'],
      ['echo', '~$(gh pr view'],
    ]);
    assert.deepEqual(read("echo $'open\\"), [['echo', '~open\\']]);
    assert.deepEqual(read('echo `open'), [['open'], ['echo', '~`open']]);
    assert.deepEqual(read('echo ${open'), [['echo', '~${open']]);
    assert.deepEqual(read('echo a\\'), [['echo', 'a']]);
  });
});
