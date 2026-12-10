// A stand-in for the `vscode` module, so extension.js can be required under
// plain `node --test`. It covers exactly what the extension touches at load,
// in activate(), and in the code paths the tests drive — nothing more. The
// filesystem calls are real (vscode.workspace.fs is backed by node:fs on
// uri.fsPath), so a test can assert what was and was not written to disk.
"use strict";

const Module = require("module");
const fs = require("fs/promises");
const fsSync = require("node:fs");
const path = require("path");

class Uri {
  constructor(fsPath) {
    this.scheme = "file";
    this.fsPath = fsPath;
    this.path = fsPath;
  }
  static file(p) {
    return new Uri(path.resolve(p));
  }
  static joinPath(base, ...segments) {
    return new Uri(path.join(base.fsPath, ...segments));
  }
  toString() {
    return "file://" + this.fsPath;
  }
}

class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (listener) => {
      this.listeners.push(listener);
      return { dispose: () => this.listeners.splice(this.listeners.indexOf(listener), 1) };
    };
  }
  fire(e) {
    for (const l of [...this.listeners]) l(e);
  }
  dispose() {}
}

class Range {
  constructor(a, b, c, d) {
    this.start = typeof a === "object" ? a : { line: a, character: b };
    this.end = typeof a === "object" ? b : { line: c, character: d };
  }
}

class Diagnostic {
  constructor(range, message, severity) {
    this.range = range;
    this.message = message;
    this.severity = severity;
  }
}

// The 1.101 shape the extension feature-detects: label, command, args, env and the
// optional fifth `version` argument ("if this changes, the editor will indicate that
// tools have changed").
class McpStdioServerDefinition {
  constructor(label, command, args, env, version) {
    this.label = label;
    this.command = command;
    this.args = args;
    this.env = env;
    this.version = version;
  }
}

function makeStub() {
  const state = {
    settings: {}, // "si-a11y.<key>" -> value
    isTrusted: true,
    workspaceFolders: [],
    textDocuments: [],
    findFilesResult: [],
    findFilesCalls: [],
    messages: [], // every showXMessage call: { kind, message, items }
    answer: undefined, // what the next showInformationMessage resolves to
    outputLines: [],
    diagnostics: new Map(), // uri.toString() -> { uri, items }
    openedDocuments: [], // uris passed to openTextDocument
    watchers: [],
    commands: {},
    saveHandlers: [],
    // every lm.registerMcpServerDefinitionProvider call: { id, provider, changes },
    // `changes` counting the onDidChangeMcpServerDefinitions firings since the
    // registration, which is when VS Code itself subscribes.
    mcpProviders: [],
  };

  const trustGranted = new EventEmitter();
  const foldersChanged = new EventEmitter();

  const diagnostics = {
    set(uri, items) {
      state.diagnostics.set(uri.toString(), { uri, items });
    },
    delete(uri) {
      state.diagnostics.delete(uri.toString());
    },
    forEach(fn) {
      for (const { uri, items } of state.diagnostics.values()) fn(uri, items);
    },
    dispose() {},
  };

  const message = (kind) => (text, ...items) => {
    state.messages.push({ kind, message: text, items });
    return Promise.resolve(state.answer);
  };

  const vscode = {
    Uri,
    EventEmitter,
    Range,
    Diagnostic,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    env: { isTelemetryEnabled: true },
    languages: { createDiagnosticCollection: () => diagnostics },
    McpStdioServerDefinition,
    lm: {
      registerMcpServerDefinitionProvider(id, provider) {
        const entry = { id, provider, changes: 0 };
        provider.onDidChangeMcpServerDefinitions(() => {
          entry.changes += 1;
        });
        state.mcpProviders.push(entry);
        return { dispose() {} };
      },
    },
    commands: {
      registerCommand(id, fn) {
        state.commands[id] = fn;
        return { dispose() {} };
      },
    },
    window: {
      createOutputChannel: () => ({
        appendLine: (l) => state.outputLines.push(l),
        show() {},
        dispose() {},
      }),
      showInformationMessage: message("info"),
      showWarningMessage: message("warning"),
      showErrorMessage: message("error"),
      activeTextEditor: undefined,
      showTextDocument: async () => {},
    },
    workspace: {
      get isTrusted() {
        return state.isTrusted;
      },
      get workspaceFolders() {
        return state.workspaceFolders;
      },
      get textDocuments() {
        return state.textDocuments;
      },
      getConfiguration(section) {
        return {
          get: (key, fallback) => {
            const full = `${section}.${key}`;
            return Object.prototype.hasOwnProperty.call(state.settings, full) ? state.settings[full] : fallback;
          },
          update: async (key, value) => {
            state.settings[`${section}.${key}`] = value;
          },
        };
      },
      onDidSaveTextDocument(fn) {
        state.saveHandlers.push(fn);
        return { dispose() {} };
      },
      onDidCloseTextDocument: () => ({ dispose() {} }),
      onDidChangeWorkspaceFolders: foldersChanged.event,
      onDidGrantWorkspaceTrust: trustGranted.event,
      createFileSystemWatcher(glob) {
        const w = {
          glob,
          change: new EventEmitter(),
          create: new EventEmitter(),
          del: new EventEmitter(),
          dispose() {},
        };
        w.onDidChange = w.change.event;
        w.onDidCreate = w.create.event;
        w.onDidDelete = w.del.event;
        state.watchers.push(w);
        return w;
      },
      async findFiles(include, exclude, max) {
        state.findFilesCalls.push({ include, exclude, max });
        return state.findFilesResult.slice(0, max);
      },
      async openTextDocument(uri) {
        state.openedDocuments.push(uri);
        const text = await fs.readFile(uri.fsPath, "utf8");
        return {
          uri,
          fileName: uri.fsPath,
          getText: () => text,
          positionAt: (i) => ({ line: 0, character: i }),
        };
      },
      fs: {
        stat: (uri) => fs.stat(uri.fsPath),
        readFile: async (uri) => Buffer.from(await fs.readFile(uri.fsPath)),
        writeFile: async (uri, data) => {
          await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
          await fs.writeFile(uri.fsPath, data);
        },
      },
    },
    // Test-only handles.
    __state: state,
    __grantTrust() {
      state.isTrusted = true;
      trustGranted.fire();
    },
  };
  return vscode;
}

/**
 * Install the stub so `require("vscode")` resolves to it, then require the
 * extension fresh. Returns { vscode, extension, context }.
 */
/** Every extension instance this process loaded, so a teardown can wait for all of them. */
const loadedExtensions = [];

/**
 * Remove temp folders a test made, after every loaded extension's pending work has
 * landed. The extension appends to its activity log through an async tail
 * (logToFile, `logTail`), and a test that calls refreshSteering or healStalePaths
 * after its last `pendingActivation()` queues another append; removing the folder
 * that holds `.storage/si-a11y.log` while that append is in flight is a race the
 * macOS runs never lost and a Linux runner did (CI on 27 October 2026, Node 22:
 * `ENOTEMPTY: directory not empty, rmdir` from `fs.rmSync`, the J21 class of
 * failure). Waiting on `pendingActivation()` drains activation, the heal chain and
 * the log tail; the retries cover a file system that is slow to report the removal.
 * @param {...string} dirs
 */
async function removeWorkspace(...dirs) {
  for (const ext of loadedExtensions) {
    try {
      await ext.__test.pendingActivation();
    } catch {
      // A test that made activation fail still owns its folder; remove it anyway.
    }
  }
  for (const dir of dirs) fsSync.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 });
}

function loadExtension({ workspaceRoot, storageRoot, extensionPath: extensionPathOverride, globalMemento } = {}) {
  const vscode = makeStub();
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (request === "vscode") return "vscode";
    return original.call(this, request, ...rest);
  };
  require.cache["vscode"] = { id: "vscode", filename: "vscode", loaded: true, exports: vscode };

  // The real extension folder by default (its bundled engine runs); a test may
  // point at test/fake-extension to drive a controllable stand-in engine.
  const extensionPath = extensionPathOverride || path.resolve(__dirname, "..");
  delete require.cache[require.resolve("../extension.js")];
  const extension = require("../extension.js");
  loadedExtensions.push(extension);

  const memento = new Map();
  // globalState is shared by every window on a machine; a test passes the same Map
  // to a second loadExtension to stand for a second window or a later session.
  const global = globalMemento || new Map();
  const context = {
    subscriptions: [],
    extensionPath,
    globalStorageUri: Uri.file(storageRoot || path.join(workspaceRoot || extensionPath, ".storage")),
    extension: { packageJSON: require("../package.json") },
    workspaceState: {
      get: (k) => memento.get(k),
      update: async (k, v) => {
        memento.set(k, v);
      },
    },
    globalState: {
      get: (k) => global.get(k),
      update: async (k, v) => {
        global.set(k, v);
      },
    },
  };
  if (workspaceRoot) {
    vscode.__state.workspaceFolders = [{ uri: Uri.file(workspaceRoot), name: path.basename(workspaceRoot), index: 0 }];
  }
  return { vscode, extension, context, memento, globalMemento: global };
}

module.exports = { loadExtension, removeWorkspace, Uri };
