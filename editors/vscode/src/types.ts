import * as vscode from "vscode";

export interface Entry {
  id: string;
  path: string;
  kind: string;
}
export interface Snapshot {
  file: string;
  text: string;
  rev: number;
}
export interface Project {
  slug: string;
  url: string;
  root: string;
  server: string;
  title: string;
}
export interface Host {
  context: vscode.ExtensionContext;
  output: vscode.OutputChannel;
  cli(): string;
  project?: Project;
  files: Entry[];
  rpc<T = any>(method: string, params?: object): Promise<T>;
  onNotification: vscode.Event<{ method: string; params: any }>;
  onProject: vscode.Event<void>;
  onFiles: vscode.Event<void>;
  uri(file: Entry): vscode.Uri;
  entry(uri: vscode.Uri): Entry | undefined;
  open(file: Entry, offset?: number): Promise<void>;
  flush(): Promise<void>;
}
export type Format = "html" | "pdf";
export interface RenderResult {
  format: Format;
  bytes: Uint8Array;
  file: Entry;
  log: string;
}
export interface Preview {
  show(file?: Entry): Promise<void>;
  result(value: RenderResult): Promise<void>;
  stale(): void;
  dispose(): void;
}
export interface Sync {
  flush(): Promise<void>;
  dispose(): void;
}
