// The page's side of the C language server (src/lsp/worker.js).
//
//   const lsp = languageServer();      // null when this browser cannot run it
//   lsp.client                         // a @codemirror/lsp-client LSPClient
//   lsp.status()                       // {state, loaded, total, message}
//   lsp.subscribe(fn)                  // fn(status) on every change; returns unsubscribe
//   lsp.writeFiles({path: text})       // files clangd may read (headers, ladder.h)
//   lsp.onDisplayFile(fn)              // fn(uri) shows that file's editor (for go to
//                                      // definition across tabs); returns unsubscribe
//
// One clangd serves the whole visit: it starts the first time an exercise
// page asks for it and keeps running across exercises. Editors join it with
// client.plugin(uri); see src/editor.js.
import { LSPClient, LSPPlugin, Workspace, languageServerExtensions } from '@codemirror/lsp-client';

/* global __CLANGD_VERSION__ */
const VERSION = typeof __CLANGD_VERSION__ === 'string' ? __CLANGD_VERSION__ : 'none';

export const WORKSPACE_ROOT = 'file:///work';

/** The file URI an exercise file has inside clangd's file system. */
export function fileUri(slug, name) {
  return `${WORKSPACE_ROOT}/${slug}/${name}`;
}

/** Why this browser cannot run clangd, or null if it can. */
export function unsupportedReason(env = globalThis) {
  if (VERSION === 'none') return 'this build of the site does not include the C language server';
  if (typeof env.WebAssembly !== 'object') return 'this browser has no WebAssembly';
  if (typeof env.SharedArrayBuffer !== 'function' || env.crossOriginIsolated === false) {
    return 'this page is not cross-origin isolated, so the browser does not allow the shared memory clangd needs (reloading the page may fix this)';
  }
  if (typeof env.DecompressionStream !== 'function') return 'this browser has no DecompressionStream';
  if (typeof env.Worker !== 'function') return 'this browser has no Web Workers';
  return null;
}

let instance = null;

/**
 * The client's default workspace (one editor per file), plus displayFile
 * that brings a file's tab to the front, so go to definition can jump
 * from the solution to the exercise's header.
 */
class ExerciseWorkspace extends Workspace {
  constructor(client) {
    super(client);
    this.files = [];
    this.versions = Object.create(null);
    this.display = null; // (uri) => void, set by the exercise page
  }

  nextVersion(uri) {
    this.versions[uri] = (this.versions[uri] ?? -1) + 1;
    return this.versions[uri];
  }

  syncFiles() {
    const result = [];
    for (const file of this.files) {
      const plugin = LSPPlugin.get(file.view);
      if (!plugin) continue;
      const changes = plugin.unsyncedChanges;
      if (!changes.empty) {
        result.push({ changes, file, prevDoc: file.doc });
        file.doc = file.view.state.doc;
        file.version = this.nextVersion(file.uri);
        plugin.clear();
      }
    }
    return result;
  }

  openFile(uri, languageId, view) {
    const old = this.getFile(uri);
    if (old) this.closeFile(uri, old.view);
    const file = { uri, languageId, version: this.nextVersion(uri), doc: view.state.doc, view, getView: () => view };
    this.files.push(file);
    this.client.didOpen(file);
  }

  closeFile(uri, view) {
    const file = this.getFile(uri);
    if (!file || (view && file.view !== view)) return;
    this.files = this.files.filter((f) => f !== file);
    this.client.didClose(uri);
  }

  displayFile(uri) {
    const file = this.getFile(uri);
    if (!file) return Promise.resolve(null);
    this.display?.(uri);
    return Promise.resolve(file.view);
  }
}

export function languageServer() {
  if (instance) return instance;
  if (unsupportedReason()) return null;

  let status = { state: 'loading', loaded: 0, total: 0, message: '' };
  const listeners = new Set();
  const setStatus = (next) => {
    status = { ...status, ...next };
    for (const fn of listeners) fn(status);
  };

  const worker = new Worker(new URL('lsp-worker.js', document.baseURI), { type: 'module', name: 'clangd' });
  const handlers = new Set();
  const transport = {
    send(message) {
      worker.postMessage({ type: 'lsp', message });
    },
    subscribe(handler) {
      handlers.add(handler);
    },
    unsubscribe(handler) {
      handlers.delete(handler);
    },
  };
  const client = new LSPClient({
    rootUri: WORKSPACE_ROOT,
    // The first requests wait for clangd to parse the system headers.
    timeout: 20000,
    workspace: (c) => new ExerciseWorkspace(c),
    extensions: languageServerExtensions(),
  });

  worker.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg?.type === 'lsp') {
      for (const h of handlers) h(msg.message);
    } else if (msg?.type === 'progress') {
      setStatus({ loaded: msg.loaded, total: msg.total });
    } else if (msg?.type === 'ready') {
      client.connect(transport);
      setStatus({ state: 'starting' });
      client.initializing.then(
        () => setStatus({ state: 'ready' }),
        (err) => setStatus({ state: 'failed', message: err?.message ?? String(err) }),
      );
    } else if (msg?.type === 'failed') {
      if (client.connected) client.disconnect();
      setStatus({ state: 'failed', message: msg.message });
    }
  });
  worker.addEventListener('error', (event) => {
    setStatus({ state: 'failed', message: event.message || 'the language server worker failed to load' });
  });
  worker.postMessage({ type: 'start', base: new URL('clangd/', document.baseURI).href, version: VERSION });

  instance = {
    client,
    status: () => status,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    writeFiles(files) {
      worker.postMessage({ type: 'files', files });
    },
    onDisplayFile(fn) {
      client.workspace.display = fn;
      return () => {
        if (client.workspace.display === fn) client.workspace.display = null;
      };
    },
  };
  return instance;
}
