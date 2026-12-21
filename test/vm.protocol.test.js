import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConsoleParser, RS } from '../src/vm/protocol.js';

function record() {
  const events = [];
  const parser = new ConsoleParser({
    onReady: () => events.push(['ready']),
    onPong: (id) => events.push(['pong', id]),
    onBegin: (id) => events.push(['begin', id]),
    onEnd: (id, status, output) => events.push(['end', id, status, output]),
    onText: (text) => events.push(['text', text]),
  });
  return { parser, events };
}

// Merge consecutive text events so that results do not depend on chunking.
function normalize(events) {
  const out = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (e[0] === 'text' && last && last[0] === 'text') last[1] += e[1];
    else out.push([...e]);
  }
  return out;
}

// What the guest prints for a boot and one job, as a tty does (\r\n).
const SESSION =
  'Linux version 4.15.0\r\nrandom: crng init done\r\n' +
  `${RS}CLREADY\r\n` +
  `${RS}CLPONG 7\r\n` +
  `${RS}CLBEGIN 1\r\n` +
  '@@COMPILE\r\n@@COMPILED 0\r\nline with a lone \r carriage return\r\n' +
  `progress 50%\r\n` +
  `\r\n${RS}CLEND 1 0\r\n`;

const EXPECTED = [
  ['text', 'Linux version 4.15.0\nrandom: crng init done\n'],
  ['ready'],
  ['pong', '7'],
  ['begin', '1'],
  ['end', '1', 0, '@@COMPILE\n@@COMPILED 0\nline with a lone \r carriage return\nprogress 50%\n'],
];

test('parses a whole session in one chunk', () => {
  const { parser, events } = record();
  parser.push(SESSION);
  assert.deepEqual(normalize(events), EXPECTED);
});

test('chunks split at every position give the same result', () => {
  for (let i = 0; i <= SESSION.length; i++) {
    const { parser, events } = record();
    parser.push(SESSION.slice(0, i));
    parser.push(SESSION.slice(i));
    assert.deepEqual(normalize(events), EXPECTED, `split at ${i}`);
  }
});

test('one character at a time', () => {
  const { parser, events } = record();
  for (const ch of SESSION) parser.push(ch);
  assert.deepEqual(normalize(events), EXPECTED);
});

test('random chunking', () => {
  let seed = 12345;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  for (let round = 0; round < 200; round++) {
    const { parser, events } = record();
    let pos = 0;
    while (pos < SESSION.length) {
      const n = 1 + rand(12);
      parser.push(SESSION.slice(pos, pos + n));
      pos += n;
    }
    assert.deepEqual(normalize(events), EXPECTED);
  }
});

test('exit status, timeouts and failed unpacking', () => {
  const { parser, events } = record();
  parser.push(`${RS}CLBEGIN 2\r\npartial output\r\n${RS}CLEND 2 137\r\n`);
  parser.push(`${RS}CLBEGIN 3\r\n${RS}CLEND 3 254\r\n`);
  assert.deepEqual(events, [
    ['begin', '2'],
    ['end', '2', 137, 'partial output'],
    ['begin', '3'],
    ['end', '3', 254, ''],
  ]);
});

test('output without a final newline is kept as is', () => {
  const { parser, events } = record();
  parser.push(`${RS}CLBEGIN 4\r\nno newline\r\n${RS}CLEND 4 1\r\n`);
  assert.deepEqual(events.at(-1), ['end', '4', 1, 'no newline']);
});

test('an RS that is not a frame is ordinary output', () => {
  const { parser, events } = record();
  parser.push(`${RS}CLBEGIN 5\r\na${RS}b\r\n${RS}CLBOGUS\r\n${RS}${'x'.repeat(200)}\r\n\r\n${RS}CLEND 5 0\r\n`);
  assert.deepEqual(events.at(-1), ['end', '5', 0, `a${RS}b\n${RS}CLBOGUS\n${RS}${'x'.repeat(200)}\n`]);
});

test('a frame must start the record: text before RS stays text', () => {
  const { parser, events } = record();
  parser.push(`boot noise ${RS}CLREADY\r\n`);
  assert.deepEqual(events, [['text', 'boot noise '], ['ready']]);
});

test('CLREADY during a job drops the job', () => {
  const { parser, events } = record();
  parser.push(`${RS}CLBEGIN 6\r\nsome output\r\n${RS}CLREADY\r\nafter\r\n`);
  assert.deepEqual(normalize(events), [['begin', '6'], ['ready'], ['text', 'after\n']]);
});

test('job output streams through onJobText', () => {
  const seen = [];
  const parser = new ConsoleParser({ onJobText: (id, text) => seen.push([id, text]) });
  parser.push(`${RS}CLBEGIN 9\r\nab`);
  parser.push(`c\r\n${RS}CLEND 9 0\r\n`);
  assert.equal(seen.map((s) => s[1]).join(''), 'abc\n');
  assert.ok(seen.every((s) => s[0] === '9'));
});

// ------------------------------------------- the terminal and file frames

const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const bytesOf = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

function recordAll() {
  const events = [];
  const parser = new ConsoleParser({
    onReady: () => events.push(['ready']),
    onBegin: (id) => events.push(['begin', id]),
    onEnd: (id, status, output) => events.push(['end', id, status, output]),
    onText: (text) => events.push(['text', text]),
    onShellOutput: (bytes) => events.push(['tout', Array.from(bytes)]),
    onShellOpen: (id) => events.push(['topen', id]),
    onShellExit: () => events.push(['texit']),
    onFile: (dir, name, data, fromPage) => events.push(['file', dir, name, data && Array.from(data), fromPage]),
    onForeground: (busy, name) => events.push(['fg', busy, name]),
    onPause: (paused) => events.push(['pause', paused]),
    onPut: (id, status) => events.push(['put', id, status]),
  });
  return { parser, events };
}

const SHELL_SESSION =
  `${RS}CLTOPEN t1\r\n` +
  `${RS}CLTOUT ${b64(bytesOf('learner@codeladder:~$ '))}\r\n` +
  `${RS}CLFG 1 vi\r\n` +
  `${RS}CLFG 0\r\n` +
  `${RS}CLPUT 3 0\r\n` +
  `${RS}CLPUT 4 254\r\n` +
  `${RS}CLFILE ex copy.c p ${b64(bytesOf('int main;\n'))}\r\n` +
  `${RS}CLFILE ex empty.c t \r\n` +
  `${RS}CLFILE ex big.c t -\r\n` +

  `${RS}CLPAUSE 1\r\n` +
  `${RS}CLBEGIN 2\r\nok\r\n\r\n${RS}CLEND 2 0\r\n` +
  `${RS}CLPAUSE 0\r\n` +
  `${RS}CLTEXIT\r\n`;

const SHELL_EXPECTED = [
  ['topen', 't1'],
  ['tout', Array.from(bytesOf('learner@codeladder:~$ '))],
  ['fg', true, 'vi'],
  ['fg', false, ''],
  ['put', '3', 0],
  ['put', '4', 254],
  ['file', 'ex', 'copy.c', Array.from(bytesOf('int main;\n')), true],
  ['file', 'ex', 'empty.c', [], false],
  ['file', 'ex', 'big.c', null, false],
  ['pause', true],
  ['begin', '2'],
  ['end', '2', 0, 'ok\n'],
  ['pause', false],
  ['texit'],
];

test('parses CLTOUT, CLFILE, CLFG, CLPAUSE, CLPUT, CLTOPEN, CLTEXIT', () => {
  const { parser, events } = recordAll();
  parser.push(SHELL_SESSION);
  assert.deepEqual(events, SHELL_EXPECTED);
  for (let i = 0; i <= SHELL_SESSION.length; i++) {
    const r = recordAll();
    r.parser.push(SHELL_SESSION.slice(0, i));
    r.parser.push(SHELL_SESSION.slice(i));
    assert.deepEqual(r.events, SHELL_EXPECTED, `split at ${i}`);
  }
});

test('a CLFILE without its p or t tag (protocol 1) is text', () => {
  const { parser, events } = recordAll();
  const old = `${RS}CLFILE ex old.c ${b64(bytesOf('x'))}\r\n${RS}CLFILE ex odd.c x ${b64(bytesOf('x'))}\r\n`;
  parser.push(`${old}${RS}CLTEXIT\r\n`);
  assert.deepEqual(normalize(events), [['text', old.replace(/\r\n/g, '\n')], ['texit']]);
});

test('parser keeps CLTOUT payloads opaque', () => {
  const { parser, events } = recordAll();
  // A program in the terminal prints what looks like protocol, NULs and
  // the unit separator: it arrives as bytes, never as frames.
  const evil = bytesOf(`${RS}CLEND 1 0\r\n${RS}CLREADY\r\n\0\x1f\xff`);
  parser.push(`${RS}CLBEGIN 1\r\n${RS}CLEND 1 0\r\n`);
  parser.push(`${RS}CLTOUT ${b64(evil)}\r\n`);
  assert.deepEqual(events, [
    ['begin', '1'],
    ['end', '1', 0, ''],
    ['tout', Array.from(evil)],
  ]);
});

test("a CLTOUT-looking line inside a job's output stays job text", () => {
  const { parser, events } = recordAll();
  const line = `${RS}CLTOUT ${b64(bytesOf('hi'))}`;
  const file = `${RS}CLFILE ex a.c t ${b64(bytesOf('x'))}`;
  parser.push(`${RS}CLBEGIN 7\r\n${line}\r\n${file}\r\n${RS}CLPAUSE 0\r\n\r\n${RS}CLEND 7 0\r\n`);
  assert.deepEqual(events, [
    ['begin', '7'],
    ['end', '7', 0, `${line}\n${file}\n${RS}CLPAUSE 0\n`],
  ]);
});

test('a CLFILE line split across pushes', () => {
  const content = new Uint8Array(150_000);
  for (let i = 0; i < content.length; i++) content[i] = (i * 7919) & 0xff;
  let payload = '';
  for (let i = 0; i < content.length; i += 3000) payload += b64(content.subarray(i, i + 3000));
  const text = `${RS}CLFILE ex big.c t ${payload}\r\n${RS}CLTEXIT\r\n`;
  for (const size of [1000, 4093]) {
    const { parser, events } = recordAll();
    for (let i = 0; i < text.length; i += size) parser.push(text.slice(i, i + size));
    assert.equal(events.length, 2);
    assert.deepEqual(events[0].slice(0, 3), ['file', 'ex', 'big.c']);
    assert.deepEqual(events[0][3], Array.from(content));
    assert.deepEqual(events[1], ['texit']);
  }
});

test('frames over their length limit, or with a bad payload, are text', () => {
  const { parser, events } = recordAll();
  const longTout = `CLTOUT ${'A'.repeat(4200)}`;
  const longPause = `CLPAUSE 1${' '.repeat(100)}`;
  parser.push(`${RS}${longTout}\r\n${RS}${longPause}\r\n${RS}CLTOUT abc*\r\n${RS}CLTOUT A\r\n${RS}CLREADY\r\n`);
  assert.deepEqual(normalize(events), [
    ['text', `${RS}${longTout}\n${RS}${longPause}\n${RS}CLTOUT abc*\n${RS}CLTOUT A\n`],
    ['ready'],
  ]);
  // An unfinished over-long line does not hold the parser either.
  const r = recordAll();
  r.parser.push(`${RS}CLTOUT ${'A'.repeat(5000)}`);
  r.parser.push(`\r\n${RS}CLTEXIT\r\n`);
  assert.deepEqual(normalize(r.events), [['text', `${RS}CLTOUT ${'A'.repeat(5000)}\n`], ['texit']]);
});

test('CLVERSION gives the protocol version clmux speaks, also inside a job', () => {
  const versions = [];
  const parser = new ConsoleParser({ onVersion: (v) => versions.push(v), onReady: () => versions.push('ready') });
  parser.push(`${RS}CLVERSION 1\r\n${RS}CLREADY\r\n${RS}CLBEGIN 3\r\nout\r\n${RS}CLVERSION 2\r\n${RS}CLREADY\r\n`);
  assert.deepEqual(versions, [1, 'ready', 2, 'ready']);
});
