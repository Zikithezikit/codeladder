// Tests for the C language server plumbing (src/lsp/) and editor settings.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { frameMessage, MessageReader } from '../src/lsp/framing.js';
import { fileUri, unsupportedReason } from '../src/lsp/client.js';
import { parseEditorSettings } from '../src/editor-settings.js';

const decode = (chunks) => chunks.map((c) => new TextDecoder().decode(c));

describe('LSP framing', () => {
  test('frames a message as header, blank line and body, counting UTF-8 bytes', () => {
    const json = '{"text":"héllo → ✓"}';
    const chunks = frameMessage(json);
    assert.equal(chunks.length, 3);
    const body = new TextEncoder().encode(json);
    assert.deepEqual(decode(chunks), [`Content-Length: ${body.length}\r\n`, '\r\n', json]);
    assert.ok(body.length > json.length);
  });

  test('reads messages byte by byte, across message boundaries', () => {
    const got = [];
    const reader = new MessageReader((m) => got.push(m));
    const a = '{"id":1,"result":"ü"}';
    const b = '{"id":2,"result":null}';
    const bytes = [...frameMessage(a), ...frameMessage(b)].flatMap((c) => [...c]);
    for (const byte of bytes) reader.pushByte(byte);
    assert.deepEqual(got, [a, b]);
  });

  test('reads chunks, ignores other headers and stray bytes before a header', () => {
    const got = [];
    const reader = new MessageReader((m) => got.push(m));
    const enc = new TextEncoder();
    reader.push(enc.encode('noise\r\n\r\nContent-Type: x\r\nContent-Length: 2\r\n\r\n{}'));
    assert.deepEqual(got, ['{}']);
  });
});

describe('language server client helpers', () => {
  test('file URIs live under the workspace root', () => {
    assert.equal(fileUri('copy-file', 'copy_file.c'), 'file:///work/copy-file/copy_file.c');
  });

  test('explains why a browser cannot run clangd', () => {
    // The build defines __CLANGD_VERSION__; without it the module says so.
    assert.match(unsupportedReason({}), /does not include the C language server/);
  });
});

describe('editor settings', () => {
  test('defaults: vim off, assistant on', () => {
    assert.deepEqual(parseEditorSettings(null), { vim: false, assist: true });
    assert.deepEqual(parseEditorSettings('not json'), { vim: false, assist: true });
  });

  test('keeps known boolean fields only', () => {
    assert.deepEqual(parseEditorSettings('{"vim":true,"assist":"yes","x":1}'), { vim: true, assist: true });
    assert.deepEqual(parseEditorSettings('{"assist":false}'), { vim: false, assist: false });
  });
});
