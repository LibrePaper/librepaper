import * as vscode from "vscode";
import type { Entry, Host, Snapshot, Sync } from "./types";
import { normaliseLf, rebaseQueued, replacement, utf8ToUtf16 } from "./changes";

interface FileState {
  entry: Entry;
  text: string;
  rev: number;
  // A write is kept until the bridge acknowledges it.  This is also the
  // guard which prevents an unrelated remote notification from overwriting a
  // locally edited buffer.
  desired?: string;
  inFlight?: string;
  queue: Promise<void>;
  ready: Promise<void>;
  loaded: boolean;
}

function key(file: Entry): string {
  return file.id;
}

export function createSync(host: Host): Sync {
  const states = new Map<string, FileState>();
  const emitter = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  const applying = new Set<string>();
  let disposed = false;

  const stateFor = (file: Entry): FileState => {
    let state = states.get(key(file));
    if (!state) {
      state = { entry: file, text: "", rev: 0, queue: Promise.resolve(), ready: Promise.resolve(), loaded: false };
      states.set(key(file), state);
      state.ready = load(state);
    } else state.entry = file;
    return state;
  };

  async function load(state: FileState): Promise<void> {
    const snapshot = await host.rpc<Snapshot>("read", { file: state.entry.id });
    if (!state.desired && !state.loaded) setSnapshot(state, snapshot);
    state.loaded = true;
  }

  function setSnapshot(state: FileState, snapshot: Snapshot): void {
    state.text = normaliseLf(String(snapshot.text));
    state.rev = Number.isInteger(snapshot.rev) ? (snapshot.rev as number) : state.rev;
  }

  function changed(state: FileState): void {
    if (!disposed) emitter.fire([{ type: vscode.FileChangeType.Changed, uri: host.uri(state.entry) }]);
  }

  async function push(state: FileState, desired: string): Promise<void> {
    const base = state.text;
    state.inFlight = desired;
    const edit = replacement(base, desired);
    if (edit.start === edit.end && !edit.text) {
      if (state.desired === desired) state.desired = undefined;
      state.inFlight = undefined;
      return;
    }
    const snapshot = await host.rpc<Snapshot>("edit", {
      file: state.entry.id,
      rev: state.rev,
      start: edit.start,
      end: edit.end,
      text: edit.text,
    });
    // The bridge returns the rebased document, not merely our requested text.
    // Accepting it is what keeps concurrent remote edits and local edits in
    // the same order without an echo loop.
    setSnapshot(state, snapshot);
    const queued = state.desired !== desired ? state.desired : undefined;
    const next = queued === undefined ? state.text : rebaseQueued(desired, queued, state.text);
    state.desired = next === state.text ? undefined : next;
    await reconcile(state, next);
    state.inFlight = undefined;
    changed(state);
  }

  function write(state: FileState, value: string): Promise<void> {
    const desired = normaliseLf(value);
    state.desired = desired;
    state.queue = state.queue
      .catch((error) => {
        host.output.appendLine(`Could not sync ${state.entry.path}: ${String(error)}`);
      })
      .then(async () => {
        // Drain to the latest buffer contents.  Intermediate VS Code saves need
        // not become separate bridge operations.
        const target = state.desired;
        if (target === undefined) return;
        await push(state, target);
        // A newer write may have arrived while the RPC was in flight.
        if (state.desired !== undefined) await push(state, state.desired);
      })
      .catch((error) => {
        state.inFlight = undefined;
        throw error;
      });
    return state.queue;
  }

  const onDocumentChanged = vscode.workspace.onDidChangeTextDocument((event) => {
    if (event.document.uri.scheme !== "librepaper" || applying.has(event.document.uri.toString())) return;
    if (event.contentChanges.length === 0) return;
    const file = host.entry(event.document.uri);
    if (!file || file.kind !== "text") return;
    const state = stateFor(file);
    void write(state, event.document.getText()).catch((error) => {
      host.output.appendLine(`Could not sync ${state.entry.path}: ${String(error)}`);
      void vscode.window.showErrorMessage(
        `LibrePaper could not sync ${file.path}. Copy your changes before reopening. ${String(error)}`,
      );
    });
  });

  const onWillSave = vscode.workspace.onWillSaveTextDocument((event) => {
    if (event.document.uri.scheme !== "librepaper") return;
    event.waitUntil(
      (async () => {
        const file = host.entry(event.document.uri);
        const state = file && file.kind === "text" ? stateFor(file) : undefined;
        if (state) await state.queue;
      })(),
    );
  });

  async function reconcile(state: FileState, nextText: string): Promise<void> {
    const document = vscode.workspace.textDocuments.find(
      (item) => item.uri.toString() === host.uri(state.entry).toString(),
    );
    if (!document || document.getText() === nextText) return;
    const edit = replacement(document.getText(), nextText);
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.replace(
      document.uri,
      new vscode.Range(
        document.positionAt(utf8ToUtf16(document.getText(), edit.start)),
        document.positionAt(utf8ToUtf16(document.getText(), edit.end, true)),
      ),
      edit.text,
    );
    applying.add(document.uri.toString());
    try {
      await vscode.workspace.applyEdit(workspaceEdit);
    } finally {
      applying.delete(document.uri.toString());
    }
  }

  async function applyRemote(state: FileState, snapshot: Snapshot): Promise<void> {
    const oldText = state.text;
    const nextText = normaliseLf(snapshot.text);
    state.text = nextText;
    state.rev = Number.isInteger(snapshot.rev) ? (snapshot.rev as number) : state.rev;
    state.loaded = true;
    const document = vscode.workspace.textDocuments.find(
      (item) => item.uri.toString() === host.uri(state.entry).toString(),
    );
    if (!document || document.getText() !== oldText) return;
    await reconcile(state, nextText);
  }

  const onChanged = host.onNotification((notification) => {
    if (notification.method !== "changed") return;
    const snapshot = notification.params as Partial<Snapshot> | undefined;
    if (!snapshot?.file || typeof snapshot.text !== "string" || !Number.isInteger(snapshot.rev)) return;
    const file = host.files.find((item) => item.id === snapshot.file);
    if (!file || file.kind !== "text") return;
    const state = stateFor(file);
    // A pending write owns the visible editor contents.  The edit RPC will
    // rebase it against this revision and return the merged snapshot.
    state.queue = state.queue.then(async () => {
      if (state.desired !== undefined || state.inFlight !== undefined) return;
      if (snapshot.rev === undefined || snapshot.rev <= state.rev || states.get(file.id) !== state) return;
      await applyRemote(state, snapshot as Snapshot);
      changed(state);
    });
    void state.queue.catch((error) => {
      host.output.appendLine(`Could not apply remote change to ${state.entry.path}: ${String(error)}`);
    });
  });

  const onFiles = host.onFiles(() => {
    for (const [id, state] of states) if (!host.files.some((file) => file.id === id)) states.delete(id);
  });

  const provider: vscode.FileSystemProvider = {
    onDidChangeFile: emitter.event,
    watch() {
      return new vscode.Disposable(() => undefined);
    },
    stat(uri) {
      const file = host.entry(uri);
      if (!file) {
        if (uri.path === "/") return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
        throw vscode.FileSystemError.FileNotFound(uri);
      }
      const state = stateFor(file);
      return {
        type: vscode.FileType.File,
        ctime: 0,
        mtime: 0,
        size: Buffer.byteLength(state.desired ?? state.text, "utf8"),
      };
    },
    async readFile(uri) {
      const file = host.entry(uri);
      if (!file || file.kind !== "text") throw vscode.FileSystemError.FileNotFound(uri);
      const state = stateFor(file);
      await state.ready;
      return Buffer.from(state.desired ?? state.text, "utf8");
    },
    writeFile(uri, content) {
      const file = host.entry(uri);
      if (!file || file.kind !== "text") throw vscode.FileSystemError.FileNotFound(uri);
      return write(stateFor(file), Buffer.from(content).toString("utf8"));
    },
    delete() {
      throw vscode.FileSystemError.NoPermissions("File actions are managed by LibrePaper");
    },
    rename() {
      throw vscode.FileSystemError.NoPermissions("File actions are managed by LibrePaper");
    },
    copy() {
      throw vscode.FileSystemError.NoPermissions("File actions are managed by LibrePaper");
    },
    createDirectory() {
      throw vscode.FileSystemError.NoPermissions("File actions are managed by LibrePaper");
    },
    readDirectory() {
      throw vscode.FileSystemError.NoPermissions("LibrePaper projects are not mounted as folders");
    },
  };

  const registration = vscode.workspace.registerFileSystemProvider("librepaper", provider, {
    isCaseSensitive: true,
    isReadonly: false,
  });
  return {
    async flush() {
      await Promise.all([...states.values()].map((state) => state.queue));
      await host.rpc("save");
    },
    dispose() {
      disposed = true;
      onChanged.dispose();
      onFiles.dispose();
      onDocumentChanged.dispose();
      onWillSave.dispose();
      emitter.dispose();
      registration.dispose();
    },
  };
}
