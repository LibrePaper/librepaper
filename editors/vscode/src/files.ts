import * as vscode from "vscode";
import { Entry, Host } from "./types";

export class FileItem extends vscode.TreeItem {
  constructor(
    public readonly entry: Entry,
    collapsible = vscode.TreeItemCollapsibleState.None,
  ) {
    super(entry.path.split("/").pop() || entry.path, collapsible);
    this.contextValue = entry.kind === "text" ? "librepaper.file" : "librepaper.asset";
    this.command =
      entry.kind === "text"
        ? { command: "librepaper.openFile", title: "Open file", arguments: [entry] }
        : undefined;
  }
}
type Node = { name: string; path: string; entry?: Entry; children: Map<string, Node> };
export class FilesProvider implements vscode.TreeDataProvider<FileItem> {
  private readonly changed = new vscode.EventEmitter<FileItem | undefined | null | void>();
  readonly onDidChangeTreeData = this.changed.event;
  constructor(private readonly host: Host) {
    host.onFiles(() => this.changed.fire());
    host.onProject(() => this.changed.fire());
  }
  refresh() {
    this.changed.fire();
  }
  getTreeItem(item: FileItem) {
    return item;
  }
  getChildren(item?: FileItem): FileItem[] {
    const root: Node = { name: "", path: "", children: new Map() };
    for (const entry of this.host.files.filter((file) => file.kind !== "folder")) {
      let current = root;
      const parts = entry.path.split("/").filter(Boolean);
      parts.forEach((part, index) => {
        let child = current.children.get(part);
        if (!child) {
          child = { name: part, path: current.path ? `${current.path}/${part}` : part, children: new Map() };
          current.children.set(part, child);
        }
        if (index === parts.length - 1) child.entry = entry;
        current = child;
      });
    }
    const node = item?.entry ? this.find(root, item.entry.path) : root;
    return node
      ? [...node.children.values()]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map(
            (child) =>
              new FileItem(
                child.entry || { id: child.path, path: child.path, kind: "folder" },
                child.entry ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed,
              ),
          )
      : [];
  }
  private find(root: Node, path: string) {
    let node: Node | undefined = root;
    for (const part of path.split("/")) node = node?.children.get(part);
    return node;
  }
}
export function entryOf(value: unknown): Entry | undefined {
  if (value instanceof FileItem) return value.entry.kind === "folder" ? undefined : value.entry;
  if (
    value &&
    typeof value === "object" &&
    "id" in value &&
    "path" in value &&
    typeof (value as any).id === "string" &&
    typeof (value as any).path === "string"
  )
    return value as Entry;
  return undefined;
}
