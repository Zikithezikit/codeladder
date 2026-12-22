import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { renderCall, renderConsole, renderFlow } from '../tools/diagrams.mjs';
import { downloadReadme, renderMarkdown } from '../tools/build.mjs';

describe('call diagrams', () => {
  test('mark each part and give it a row, rightmost first', () => {
    const html = renderCall('n = read(fd, buf, size)\nn: the count\nfd: a `descriptor`\nsize: the most\n');
    assert.match(html, /<span class="call-part">n<\/span> = read\(<span class="call-part">fd<\/span>, buf, <span class="call-part">size<\/span>\)/);
    const rows = [...html.matchAll(/<div class="call-row" style="--x:([\d.]+)">/g)].map((m) => Number(m[1]));
    assert.deepEqual(rows, [20, 10, 0.5]);
    assert.match(html, /a <code>descriptor<\/code>/);
    assert.match(html, /class="call-diagram call-fit-\d+"/);
  });

  test('match whole words, and fail the build on a part that is not in the call', () => {
    const html = renderCall('w = write(fd, p, n)\nw: written\nn: left\n');
    assert.match(html, /<span class="call-part">w<\/span> = write/);
    assert.match(html, /p, <span class="call-part">n<\/span>\)/);
    assert.throws(() => renderCall('x = f(a)\nb: missing\n'), /does not occur/);
    assert.throws(() => renderCall('x = f(a)\n'), /at least one/);
  });

  test('a label may stress a word, as the lesson text does', () => {
    const html = renderCall('c = accept(lfd)\nc: a **new** socket, or `-1`\nlfd: the **listening** `socket`\n');
    assert.match(html, /a <strong>new<\/strong> socket, or <code>-1<\/code>/);
    assert.match(html, /the <strong>listening<\/strong> <code>socket<\/code>/);
    assert.doesNotMatch(html, /\*\*/);
  });
});

describe('flow diagrams', () => {
  test('boxes and labeled arrows in each direction', () => {
    const html = renderFlow('[file] --read()--> [buf]\n{kernel} <--call-- [you] <--> [peer]\n');
    assert.equal((html.match(/class="flow-row"/g) ?? []).length, 2);
    assert.match(html, /flow-arrow flow-arrow-right"><span class="flow-arrow-label">read\(\)<\/span>/);
    assert.match(html, /flow-box flow-box-accent">kernel</);
    assert.match(html, /flow-arrow-left/);
    assert.match(html, /flow-arrow-both/);
  });

  test('an arrow label never swallows the next box', () => {
    const html = renderFlow('[a] <--> {b} <--> [c]\n[x] --> [y] --write(fds[1])--> [z]\n');
    assert.equal((html.match(/class="flow-box/g) ?? []).length, 6);
    assert.equal((html.match(/flow-arrow-both/g) ?? []).length, 2);
    assert.equal((html.match(/flow-arrow-label/g) ?? []).length, 1);
    assert.match(html, /flow-arrow-label">write\(fds\[1\]\)</);
  });

  test('a malformed row fails the build', () => {
    assert.throws(() => renderFlow('[a] -->'), /expected an arrow/);
    assert.throws(() => renderFlow('[a] --> [b] -->'), /expected an arrow/);
    assert.throws(() => renderFlow('[a] -- [b]'), /expected an arrow/);
    assert.throws(() => renderFlow('a --> [b]'), /expected \[box\]/);
  });
});

describe('lesson markdown', () => {
  test('console sessions, named programs and escaping', () => {
    const html = renderConsole('$ ./a <x>\nout\n');
    assert.match(html, /<span class="console-command" data-command="\.\/a &lt;x&gt;">\.\/a &lt;x&gt;<\/span>\n<span class="console-output">out<\/span>/);
    const md = renderMarkdown('```c demo.c\nint main(void) { return 0; }\n```\n\n```call\nf(<b>)\n<b>: x\n```\n');
    assert.match(md, /<figure class="code-file"><figcaption>demo.c<\/figcaption><pre class="code-block"><code class="language-c">/);
    assert.match(md, /&lt;b&gt;/);
    assert.doesNotMatch(md, /<b>/);
  });

  test('console commands carry data-command, escaped, after the prompt only', () => {
    const html = renderConsole('$ echo "a & b" > \'f\'\nplain $ output\n$ ls | wc -l\n');
    assert.match(html, /<span class="console-command" data-command="echo &quot;a &amp; b&quot; &gt; &#39;f&#39;">echo &quot;a &amp; b&quot; &gt; &#39;f&#39;<\/span>/);
    assert.match(html, /data-command="ls \| wc -l"/);
    assert.equal((html.match(/data-command=/g) ?? []).length, 2);
    assert.match(html, /<span class="console-output">plain \$ output<\/span>/);
  });

  test('lesson links point at the site in the download', () => {
    const meta = { slug: 'a', files: { solution: 'a.c', test: 'test_a.c' }, tests: [] };
    const text = downloadReadme('See [B](#/ex/b).\n', meta, 'https://example.org');
    assert.match(text, /\[B\]\(https:\/\/example\.org\/#\/ex\/b\)/);
  });
});
