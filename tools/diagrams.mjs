// Small diagram blocks for lesson READMEs, rendered to HTML at build time.
//
// Both read well as plain text, so the downloaded README.md (and GitHub)
// still make sense without this renderer.
//
// ```call
// n = read(fd, buf, size)
// n: bytes actually read; `0` at end of file, `-1` on error
// fd: an open file descriptor
// buf: where the bytes go
// size: the most bytes to read
// ```
//   The first line is the call. Each other line is `part: label`, where part
//   is text that occurs in the call (a whole word, when it starts and ends
//   with one). The diagram shows the call with a labeled line from each part.
//
// ```flow
// [file on disk] --read()--> [buf] --write()--> [copy on disk]
// {kernel} <--system call-- [your program]
// ```
//   Each line is one row. [text] is a box, {text} a highlighted box.
//   Arrows: -->, <--, <-->, with an optional label: --label-->, <--label--.
//
// Labels and box text may use `backticks` for code.

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** Escape text, turning `code` spans into <code> and **stressed** words into <strong>. */
function inline(text) {
  return String(text)
    .split(/(`[^`]+`)/)
    .map((part) => (part.length > 2 && part.startsWith('`') && part.endsWith('`')
      ? `<code>${escapeHtml(part.slice(1, -1))}</code>`
      : escapeHtml(part).replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '<strong>$1</strong>')))
    .join('');
}

const isWord = (c) => /[A-Za-z0-9_]/.test(c);
const plain = (text) => text.replace(/`|\*\*/g, '');
const longestWord = (text) => Math.max(0, ...plain(text).split(/\s+/).map((w) => w.length));

function findPart(call, part, taken) {
  const wordStart = isWord(part[0]);
  const wordEnd = isWord(part[part.length - 1]);
  for (let at = call.indexOf(part); at !== -1; at = call.indexOf(part, at + 1)) {
    const end = at + part.length;
    if (wordStart && at > 0 && isWord(call[at - 1])) continue;
    if (wordEnd && end < call.length && isWord(call[end])) continue;
    if (taken.some((t) => at < t.end && end > t.start)) continue;
    return { start: at, end };
  }
  return null;
}

/** ```call block -> HTML. Throws on a malformed block, so the build fails. */
export function renderCall(source) {
  const lines = source.split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() !== '');
  if (lines.length < 2) throw new Error('call block: needs the call on the first line and at least one "part: label" line');
  const call = lines[0].trim();
  const notes = [];
  for (const line of lines.slice(1)) {
    const m = /^\s*(.+?):\s+(.+)$/.exec(line);
    if (!m) throw new Error(`call block: expected "part: label", got: ${line}`);
    const [, part, label] = m;
    const at = findPart(call, part, notes);
    if (!at) throw new Error(`call block: "${part}" does not occur in: ${call}`);
    notes.push({ ...at, part, label });
  }

  // The call, with each annotated part marked.
  const ordered = [...notes].sort((a, b) => a.start - b.start);
  let code = '';
  let pos = 0;
  for (const n of ordered) {
    code += escapeHtml(call.slice(pos, n.start)) + `<span class="call-part">${escapeHtml(n.part)}</span>`;
    pos = n.end;
  }
  code += escapeHtml(call.slice(pos));

  // One row per label, the rightmost part first, so a label never sits
  // across the line of a part further left. Positions are in ch of the
  // monospace font, measured to the middle of each part.
  const rows = [...notes].sort((a, b) => b.start - a.start);
  const mid = (n) => (n.start + n.end) / 2;
  const rowHtml = rows
    .map((n, i) => {
      const through = rows.slice(i + 1).map((o) => `<span class="call-line" style="--x:${mid(o)}"></span>`).join('');
      return (
        `<div class="call-row" style="--x:${mid(n)}">${through}<span class="call-line call-line-end"></span>` +
        `<span class="call-label"><span class="call-part-name visually-hidden">${escapeHtml(n.part)}: </span>${inline(n.label)}</span></div>`
      );
    })
    .join('');

  // The width the lined-up layout needs (the call, and 16ch right of each
  // part for its label), in rem: monospace ch is about 0.6em, at the
  // diagram's 0.9375rem. Rounded up to a step of 4rem. In a narrower column
  // the CSS lists the labels under the call instead.
  const needCh = Math.max(call.length, ...notes.map((n) => mid(n) + 16));
  const fit = Math.min(64, Math.max(20, Math.ceil((needCh * 0.57) / 4) * 4));

  return `<figure class="call-diagram call-fit-${fit}"><pre class="call-code"><code>${code}</code></pre><div class="call-rows">${rowHtml}</div></figure>\n`;
}

const ARROW = /^(<)?--(?:(.*?)--)?(>)?$/;

/** ```flow block -> HTML. Throws on a malformed block, so the build fails. */
export function renderFlow(source) {
  const rows = source.split('\n').map((l) => l.trim()).filter(Boolean);
  if (rows.length === 0) throw new Error('flow block: empty');
  let needRem = 0;
  const html = rows.map((row) => {
    const items = [];
    let rowRem = 0;
    let rest = row;
    let expectBox = true;
    while (rest) {
      rest = rest.trimStart();
      if (expectBox) {
        const m = /^(\[([^\]]+)\]|\{([^}]+)\})/.exec(rest);
        if (!m) throw new Error(`flow block: expected [box] or {box} at: ${rest}`);
        const accent = m[3] !== undefined;
        const text = (m[2] ?? m[3]).trim();
        items.push(`<span class="flow-box${accent ? ' flow-box-accent' : ''}">${inline(text)}</span>`);
        rowRem += Math.max(Math.min(9, plain(text).length * 0.5), longestWord(text) * 0.55) + 1.6; // box text wraps between words
        rest = rest.slice(m[0].length);
      } else {
        // A label holds no "--", no braces and no box (a space and then [ or {).
        const m = /^(<?--(?:(?:(?!--|\s[[{]|[{}]).)*?--)?>?)(?=\s*[[{])/.exec(rest);
        const a = m && ARROW.exec(m[1]);
        if (!a || (!a[1] && !a[3])) throw new Error(`flow block: expected an arrow like --> or --label--> at: ${rest}`);
        const dir = a[1] && a[3] ? 'both' : a[1] ? 'left' : 'right';
        const label = (a[2] ?? '').trim();
        rowRem += Math.max(3.5, longestWord(label) * 0.48 + 0.6); // an arrow's label wraps between words
        items.push(
          `<span class="flow-arrow flow-arrow-${dir}">` +
            (label ? `<span class="flow-arrow-label">${inline(label)}</span>` : '') +
            `<span class="flow-arrow-line" aria-hidden="true"></span>` +
            `<span class="visually-hidden">${{ right: ' leads to ', left: ' comes from ', both: ' and back: ' }[dir]}</span></span>`,
        );
        rest = rest.slice(m[0].length);
      }
      expectBox = !expectBox;
    }
    if (expectBox) throw new Error(`flow block: a row must end with a box: ${row}`);
    needRem = Math.max(needRem, rowRem);
    return `<div class="flow-row">${items.join('')}</div>`;
  });
  // Below the width the widest row needs (in rem, rounded up to a step of
  // 2rem), the CSS turns the rows into columns.
  const fit = Math.min(48, Math.max(16, Math.ceil(needRem / 2) * 2));
  return `<figure class="flow-diagram flow-fit-${fit}">${html.join('')}</figure>\n`;
}

/**
 * ```console block -> HTML: `$ ` lines are commands, the rest is output.
 * Each command carries its text in data-command: the page runs it in the
 * terminal when it is clicked. Every `$ ` line is one whole command.
 */
export function renderConsole(source) {
  const body = source
    .replace(/\n$/, '')
    .split('\n')
    .map((line) =>
      line.startsWith('$ ')
        ? `<span class="console-prompt" aria-hidden="true">$ </span><span class="console-command" data-command="${escapeHtml(line.slice(2))}">${escapeHtml(line.slice(2))}</span>`
        : `<span class="console-output">${escapeHtml(line)}</span>`,
    )
    .join('\n');
  return `<pre class="code-block console-block"><code class="language-console">${body}</code></pre>\n`;
}
