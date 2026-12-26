import * as vscode from "vscode";
import type { Entry, Host } from "./types";
import { utf8ToUtf16 } from "./changes";

type AnyRecord = Record<string, any>;

const text = (value: unknown, fallback = "") => (typeof value === "string" ? value : fallback);

function rows(value: AnyRecord | AnyRecord[] | undefined): AnyRecord[] {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== "object") return [];
  for (const key of ["comments", "replies", "items", "threads"]) {
    if (Array.isArray(value[key])) return value[key];
  }
  if (value.comment && typeof value.comment === "object") return [value.comment];
  return [];
}

function idOf(comment: AnyRecord): string {
  return text(comment.id || comment.comment_id);
}

function sourceOf(comment: AnyRecord): AnyRecord {
  const attachment = comment.attachment || comment.anchor || comment.source || {};
  return attachment.source && typeof attachment.source === "object" ? attachment.source : attachment;
}

function fileOf(comment: AnyRecord): string {
  const source = sourceOf(comment);
  return text(
    comment.attachment?.resolved_file_id ||
      comment.file_id ||
      source.resolved_file_id ||
      source.file_id ||
      source.file,
  );
}

function rangeOf(comment: AnyRecord, document: vscode.TextDocument): vscode.Range {
  const attachment = comment.attachment || comment.anchor || comment.source || {};
  const source = sourceOf(comment);
  const utf = source.resolved_range_utf16 || attachment.resolved_range_utf16;
  const start = Number(source.start ?? source.from ?? (Array.isArray(utf) ? utf[0] : 0));
  const end = Number(source.end ?? source.to ?? (Array.isArray(utf) ? utf[1] : start));
  return new vscode.Range(document.positionAt(Math.max(0, start)), document.positionAt(Math.max(start, end)));
}

function authorOf(comment: AnyRecord, fallback = "LibrePaper"): vscode.CommentAuthorInformation {
  const creator = comment.creator;
  const name =
    typeof creator === "object" && creator
      ? text(creator.name || creator.display_name, fallback)
      : text(creator || comment.author_name || comment.author || comment.name, fallback);
  return { name };
}

function bodyOf(comment: AnyRecord): string {
  return text(comment.body || comment.text, "(highlight)");
}

function byteOffset(document: vscode.TextDocument, position: vscode.Position): number {
  return Buffer.byteLength(document.getText().slice(0, document.offsetAt(position)), "utf8");
}

export function createSocial(host: Host): vscode.Disposable {
  const controller = vscode.comments.createCommentController("librepaper", "LibrePaper");
  controller.commentingRangeProvider = {
    provideCommentingRanges(document) {
      return host.entry(document.uri) ? [new vscode.Range(0, 0, document.lineCount, 0)] : [];
    },
  };
  controller.options = { placeHolder: "Write a comment" };

  const threads = new Map<string, vscode.CommentThread>();
  const decorations = new Map<
    string,
    { caret: vscode.TextEditorDecorationType; selection: vscode.TextEditorDecorationType }
  >();
  let refreshToken = 0;
  let presenceTimer: ReturnType<typeof setTimeout> | undefined;

  const disposeDecorations = () => {
    for (const pair of decorations.values()) {
      pair.caret.dispose();
      pair.selection.dispose();
    }
    decorations.clear();
  };

  const clearThreads = () => {
    for (const thread of threads.values()) thread.dispose();
    threads.clear();
  };

  const entryById = (id: string): Entry | undefined => host.files.find((file) => file.id === id);

  const refresh = async () => {
    if (!host.project || host.files.length === 0) return;
    const token = ++refreshToken;
    try {
      const result = await host.rpc("comments");
      if (token !== refreshToken) return;
      const next = new Set<string>();
      for (const comment of rows(result)) {
        const commentId = idOf(comment);
        const entry = entryById(fileOf(comment));
        if (!commentId || !entry) continue;
        next.add(commentId);
        const uri = host.uri(entry);
        let document: vscode.TextDocument;
        try {
          document = await vscode.workspace.openTextDocument(uri);
        } catch {
          continue;
        }
        let replies = Array.isArray(comment.replies) ? comment.replies : undefined;
        if (!replies) {
          try {
            replies = rows(await host.rpc("replies", { comment_id: commentId }));
          } catch {
            replies = [];
          }
        }
        if (token !== refreshToken) return;
        const comments: vscode.Comment[] = [
          { body: bodyOf(comment), mode: vscode.CommentMode.Preview, author: authorOf(comment) },
        ];
        for (const reply of replies)
          comments.push({
            body: bodyOf(reply),
            mode: vscode.CommentMode.Preview,
            author: authorOf(reply, "Reply"),
          });
        const thread = controller.createCommentThread(uri, rangeOf(comment, document), comments);
        thread.contextValue = comment.resolved === true ? "resolved" : "open";
        thread.canReply = true;
        thread.label = authorOf(comment).name;
        const old = threads.get(commentId);
        old?.dispose();
        threads.set(commentId, thread);
      }
      for (const [id, thread] of threads)
        if (!next.has(id)) {
          thread.dispose();
          threads.delete(id);
        }
    } catch (error) {
      host.output.appendLine(`comments: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const selectedThread = (
    value?: vscode.CommentThread | vscode.Comment | vscode.CommentReply | AnyRecord,
  ): [string, vscode.CommentThread] | undefined => {
    const thread =
      value && "thread" in value
        ? (value as vscode.CommentReply).thread
        : (value as vscode.CommentThread | undefined);
    if (thread) for (const [id, candidate] of threads) if (candidate === thread) return [id, candidate];
    if (value && typeof value === "object") {
      const id = idOf(value as AnyRecord);
      const candidate = threads.get(id);
      if (candidate) return [id, candidate];
    }
    return undefined;
  };

  const addComment = async (value?: vscode.Uri | vscode.CommentReply, range?: vscode.Range) => {
    const reply =
      value && !(value instanceof vscode.Uri) && "thread" in value ? (value as vscode.CommentReply) : undefined;
    const editor = vscode.window.activeTextEditor;
    const uri = value instanceof vscode.Uri ? value : reply?.thread.uri;
    const document =
      editor && (!uri || editor.document.uri.toString() === uri.toString())
        ? editor.document
        : uri
          ? await vscode.workspace.openTextDocument(uri)
          : undefined;
    if (!document) return;
    const entry = host.entry(document.uri);
    if (!entry) return;
    const selected = reply?.thread.range || range || editor?.selection || new vscode.Selection(0, 0, 0, 0);
    const body =
      reply?.text || (await vscode.window.showInputBox({ prompt: "Comment", placeHolder: "Write a comment" }));
    if (!body?.trim()) return;
    await host.rpc("comment", {
      file: entry.id,
      start: byteOffset(document, selected.start),
      end: byteOffset(document, selected.end),
      motivation: "review",
      exact: document.getText(selected),
      body,
    });
    await refresh();
    reply?.thread.dispose();
  };

  const reply = async (value?: vscode.CommentThread | vscode.Comment | vscode.CommentReply) => {
    if (value && "text" in value && value.thread.comments.length === 0) {
      await addComment(value);
      return;
    }
    const found = selectedThread(value);
    if (!found) return;
    const body =
      value && "text" in value
        ? value.text
        : await vscode.window.showInputBox({ prompt: "Reply", placeHolder: "Write a reply" });
    if (!body?.trim()) return;
    await host.rpc("reply", { comment_id: found[0], body });
    await refresh();
  };

  const resolve = async (
    value: vscode.CommentThread | vscode.Comment | vscode.CommentReply | undefined,
    resolved: boolean,
  ) => {
    const found = selectedThread(value);
    if (!found) return;
    await host.rpc("resolve", { comment_id: found[0], resolved });
    await refresh();
  };

  const removeComment = async (value?: vscode.CommentThread | vscode.Comment | vscode.CommentReply) => {
    const found = selectedThread(value);
    if (!found) return;
    const confirmation = await vscode.window.showWarningMessage(
      "Delete this LibrePaper comment?",
      { modal: true },
      "Delete",
    );
    if (confirmation !== "Delete") return;
    await host.rpc("delete", { comment_id: found[0] });
    await refresh();
  };

  const publishPresence = (event?: vscode.TextEditorSelectionChangeEvent) => {
    if (presenceTimer) clearTimeout(presenceTimer);
    presenceTimer = setTimeout(() => {
      const editor = event?.textEditor || vscode.window.activeTextEditor;
      if (!editor) return;
      const entry = host.entry(editor.document.uri);
      if (!entry) return;
      const selection = event?.selections[0] || editor.selection;
      void host
        .rpc("presence", {
          file: entry.id,
          offset: byteOffset(editor.document, selection.anchor),
          selection_end: byteOffset(editor.document, selection.active),
        })
        .catch(() => undefined);
    }, 80);
  };

  const renderPresence = (value: AnyRecord) => {
    disposeDecorations();
    const people = rows(value.participants || value.people || value.presence || value.users || value);
    for (const person of people) {
      const entry = entryById(text(person.file || person.file_id));
      if (!entry || person.offset == null || !person.id) continue;
      const pair = {
        caret: vscode.window.createTextEditorDecorationType({
          after: { contentText: `  ${text(person.name, "remote")}`, color: "#8ec07c" },
        }),
        selection: vscode.window.createTextEditorDecorationType({ backgroundColor: "#31445c" }),
      };
      decorations.set(String(person.id), pair);
      for (const editor of vscode.window.visibleTextEditors) {
        if (editor.document.uri.toString() !== host.uri(entry).toString()) continue;
        const start = editor.document.positionAt(utf8ToUtf16(editor.document.getText(), Number(person.offset)));
        editor.setDecorations(pair.caret, [new vscode.Range(start, start)]);
        const end = Number(person.selection_end ?? person.offset);
        editor.setDecorations(
          pair.selection,
          end === Number(person.offset)
            ? []
            : [new vscode.Range(start, editor.document.positionAt(utf8ToUtf16(editor.document.getText(), end)))],
        );
      }
    }
  };

  const disposables: vscode.Disposable[] = [
    controller,
    vscode.commands.registerCommand("librepaper.addComment", addComment),
    vscode.commands.registerCommand("librepaper.reply", reply),
    vscode.commands.registerCommand("librepaper.resolve", (thread: vscode.CommentThread) => resolve(thread, true)),
    vscode.commands.registerCommand("librepaper.reopen", (thread: vscode.CommentThread) => resolve(thread, false)),
    vscode.commands.registerCommand("librepaper.removeComment", removeComment),
    vscode.window.onDidChangeTextEditorSelection(publishPresence),
    vscode.window.onDidChangeActiveTextEditor(() => publishPresence()),
    host.onNotification((notification) => {
      if (notification.method === "presence" || notification.method === "presence.changed")
        renderPresence(notification.params || {});
      if (
        [
          "comment",
          "comments",
          "commentsChanged",
          "comments.changed",
          "comments-changed",
          "comment.reply",
          "comment.resolve",
        ].includes(notification.method)
      )
        void refresh();
    }),
    host.onProject(() => {
      clearThreads();
      disposeDecorations();
      void refresh();
    }),
    host.onFiles(() => void refresh()),
  ];
  if (host.project && host.files.length) void refresh();
  publishPresence();
  return vscode.Disposable.from(
    ...disposables,
    new vscode.Disposable(() => {
      if (presenceTimer) clearTimeout(presenceTimer);
      clearThreads();
      disposeDecorations();
    }),
  );
}
