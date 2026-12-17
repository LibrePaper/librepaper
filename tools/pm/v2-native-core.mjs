import { after } from "node:test";
import { registerHooks } from "node:module";

const forbidden = name => /^(?:prosemirror-|@codemirror\/)/.test(name) ||
  /\/node_modules\/(?:prosemirror-[^/]+|@codemirror)\//.test(name) || /\/prosemirror\/(?:core|markdown|positions)\.js(?:[?#]|$)/.test(name);
const hook = registerHooks({ resolve(specifier, context, next) {
  if (forbidden(specifier)) throw new Error(`Forbidden native-core dependency: ${specifier}`);
  const resolved = next(specifier, context);
  if (forbidden(resolved.url)) throw new Error(`Forbidden native-core dependency: ${resolved.url}`);
  return resolved;
} });
after(() => hook.deregister());
