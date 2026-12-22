import { orgLinkRange } from "./org-objects.js";
import { htmlElements } from "./html-elements.js";
import { typstCallAt } from "./typst-edges.js";

const htmlNamespace = "http://www.w3.org/1999/xhtml";

function htmlLinkRange(link, locate) {
  const node = locate(link);
  if (node?.attrs.find(attr => attr.name === "href")?.value !== link.getAttribute("href")) return null;
  const loc = node?.sourceCodeLocation;
  if (!loc?.startTag || !loc.endTag) return null;
  return { from: loc.startOffset, to: loc.endOffset, bodyFrom: loc.startTag.endOffset, bodyTo: loc.endTag.startOffset };
}

function typstLinkRange(source, stamp) {
  // The compiler stamps the invocation from immediately after its markup hash.
  if (!stamp) return null;
  const from = stamp.from - 1;
  if (from < 0 || !source.startsWith("#link(", from)) return null;
  const call = typstCallAt(source, from, "link");
  if (!call || call.to !== stamp.to) return null;
  const args = call.node.getChild("Args");
  const contents = args?.getChildren("ContentBlock") ?? [];
  const content = contents.length === 1 ? contents[0] : null;
  if (!content || content.to !== stamp.to) return null;
  return { from, to: stamp.to, bodyFrom: content.from + 1, bodyTo: content.to - 1 };
}

export function linkObjects(doc, runs, project, position, locateHtml = htmlElements(project.texts[project.active || project.main])) {
  const targets = new Map();
  const file = project.active || project.main;
  const source = project.texts[file];
  const html = /\.html?$/i.test(file);
  const org = /\.org$/i.test(file);
  if (file !== project.main || typeof source !== "string" || !html && !org && !/\.typ$/i.test(file)) return targets;
  const links = doc.body?.querySelectorAll(html || org ? "a[href]" : "a[href][data-sourcepos]");
  if (!links?.length) return targets;
  const locate = org ? link => orgLinkRange(link, source, file, runs)
    : html ? link => htmlLinkRange(link, locateHtml) : link => typstLinkRange(source, position(link));
  const claims = new Map();

  for (const link of links) {
    if (link.namespaceURI !== htmlNamespace) continue;
    const range = locate(link);
    if (!range) continue;
    const { from, to, bodyFrom, bodyTo } = range;
    const key = `${from}:${to}`;
    const previous = claims.get(key);
    const target = { file, from, to, raw: source.slice(from, to), sourceObject: org ? "org-link" : html ? "html-link" : "typst-link",
      duplicate: Boolean(previous) };
    if (previous) previous.duplicate = true;
    claims.set(key, target);
    // Require independent text provenance inside the explicit link body.
    const walker = doc.createTreeWalker(link, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if ((runs.get(node) ?? []).some(run => run.editable && run.file === file &&
          run.from >= bodyFrom && run.to <= bodyTo &&
          source.slice(run.from, run.to) === node.data.slice(run.start, run.end))) {
        targets.set(link, target);
        break;
      }
    }
  }
  return targets;
}
