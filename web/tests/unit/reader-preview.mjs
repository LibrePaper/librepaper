import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createFramePreview } from "../../src/lib/reader/frame-preview.js";
import { englishSource } from "../helpers/english-source.mjs";

const sources = [];
const preview = createFramePreview({slug:"paper",getDocsOrigin:()=>"https://docs.example",framePath:()=>"raw",setSource:source=>sources.push(source),send:()=>{}});
assert.equal(preview.navigate(), true);
assert.equal(sources[0], "https://docs.example/raw/paper/?v=1");
assert.equal(preview.navigate(), false);
preview.dispose();

// Reader must choose the PDF frame for a one-shot Quarto PDF build; the frame
// controller deliberately refuses to deliver a PDF to the raw HTML frame.
let path = "pdf";
const messages = [];
const quartoPdf = createFramePreview({
  slug: "paper",
  getDocsOrigin: () => "https://docs.example",
  framePath: () => path,
  setSource: source => sources.push(source),
  send: message => messages.push(message),
});
assert.equal(quartoPdf.navigate(), true);
assert.match(sources.at(-1), /\/pdf\/paper\//);
quartoPdf.markReady();
assert.equal(quartoPdf.publish({ kind: "pdf", bytes: new Uint8Array([1, 2, 3]) }), true);
assert.equal(messages.at(-1).type, "preview");
quartoPdf.dispose();

// The engine's source map reaches the preview message, and is absent from it
// when the engine did not return one.
{
  const htmlMessages = [];
  const htmlPreview = createFramePreview({
    slug: "paper",
    getDocsOrigin: () => "https://docs.example",
    framePath: () => "raw",
    setSource: () => {},
    send: message => htmlMessages.push(message),
  });
  htmlPreview.navigate();
  htmlPreview.markReady();
  htmlPreview.publish({ kind: "html", html: "<p>a</p>", sources: ["paper.tex", null] });
  assert.deepEqual(htmlMessages.at(-1).sources, ["paper.tex", null]);
  htmlPreview.publish({ kind: "html", html: "<p>b</p>" });
  assert.equal("sources" in htmlMessages.at(-1), false);
  htmlPreview.dispose();
}

const readerSource = englishSource(await readFile(new URL("../../src/components/Reader.svelte", import.meta.url), "utf8"));
const menusSource = englishSource(await readFile(new URL("../../src/components/reader/Menus.svelte", import.meta.url), "utf8"));
const previewSource = englishSource(await readFile(new URL("../../src/lib/reader/preview-render.js", import.meta.url), "utf8"));
const viteSource = await readFile(new URL("../../vite.config.js", import.meta.url), "utf8");
const offlineSource = englishSource(await readFile(new URL("../../src/lib/offline-projects.js", import.meta.url), "utf8"));
const persistenceSource = englishSource(await readFile(new URL("../../src/lib/offline-persistence.js", import.meta.url), "utf8"));
const editorSource = englishSource(await readFile(new URL("../../src/components/Editor.svelte", import.meta.url), "utf8"));
// Reader links receive renderer capability before their early prepare return,
// and bind LaTeX to a stable owner across source refreshes.
assert.match(readerSource, /renderers\.offerLatex\([\s\S]*?if \(!mayEdit\) \{/);
assert.match(readerSource, /configureLatex\(format, format \? \(session \|\| readerProjectOwner\) : undefined\)/);
// The source identity stamped on a finished page is the one captured when
// that render began, never a refreshed project's live identity.
assert.match(previewSource, /const capturedProjectDigest = start\.projectDigest \|\| ""/);
assert.match(previewSource, /onRendered\(identity, capturedProjectDigest\)/);
assert.match(readerSource, /const renderedProjectCurrent = \$derived\.by\(\(\) =>\s*mayEdit \|\|/);
assert.match(readerSource, /shownVerbs = \$derived\.by\(\(\) => pending && renderedProjectCurrent/);
assert.match(readerSource, /current page is still rendering/);
assert.match(viteSource, /let watchingBuild = false;[\s\S]*?configResolved\(config\) \{ watchingBuild = Boolean\(config\.build\.watch\); \}[\s\S]*?if \(watchingBuild\)/);
assert.match(offlineSource, /request\.onblocked = \(\) => \{[\s\S]*?blocked = true;[\s\S]*?reject\(/);
assert.match(persistenceSource, /pendingFlush\.catch\(\(\) => \{\}\)\.finally/);
assert.match(editorSource, /states = new WeakMap\(\);\s*undoManager = null;\s*undoManagerDoc = null/);
assert.match(readerSource, /\["markdown", "quarto"\]\.includes\(displayedFormat\) && markdownOutput === "pdf"[\s\S]*?\? "pdf"/);
assert.match(readerSource, /const quartoPdfOffered = \$derived\(buildsHere \|\| displayedFormat !== "quarto"\)/);
assert.match(readerSource, /const markdownOutput = \$derived\(quartoPdfOffered && buildPreferences\.output === "pdf"/);
assert.match(readerSource, /const frameLoaded = \(\) => \{[\s\S]*?framePreview\.markReady\(\)[\s\S]*?replayPreview\(\)/);
assert.match(readerSource, /<Preview[\s\S]*?onload=\{\(\) => \{ if \(!popout\) frameLoaded\(\); \}\}/);
assert.doesNotMatch(readerSource, /toastDone\("(?:Quarto |Calepin )?Preview ready"/);
assert.doesNotMatch(readerSource, /say\(error\.message \|\| "could not render", true\)/);
assert.doesNotMatch(readerSource, /nothing to jump to here/);
// A compile that produced no page still says why, and says it through the
// diagnostics rather than by blanking the frame. The render itself is a
// module now, so this is asked of the module.
assert.match(previewSource, /const failed = hasError[\s\S]*?severity: "error"[\s\S]*?diagnostics\.rendered\(\{ page: false, diagnostics: failed \}\)/);
// Running a document's code is off whenever a document opens and is never
// stored. The switch is the consent, and it is given again each time.
assert.match(readerSource, /let localExecution = \$state\(false\)/);
assert.doesNotMatch(readerSource, /granted\(|local-execution\.js|localExecutionConsent/);
// Turning the switch changes who renders, so what was in flight stops and the
// pane is drawn again. Quarto has no switch: it runs on an explicit Run.
assert.match(readerSource, /function toggleLocalExecution\(\) \{\s*localExecution = !localExecution;\s*stopRendering\(\);\s*void paintPreview\(\);/);
assert.match(readerSource, /async function runCode\([^)]*\) \{[\s\S]*?if \(!runDir\.usable\) \{\s*pendingRun = \{ refreshCache \};\s*runDirPageOpen = true;[\s\S]*?backend: "local", output: toPdf \? "pdf" : "html"/);
// Switching Run code on opens the Run directory dialog. The navbar and the
// phone strip no longer show the folder; Settings > Tools does.
assert.doesNotMatch(readerSource, /RunDirectoryControl|run-directory-strip|runStrip/);
assert.match(readerSource, /<SettingsDialog [^>]*runDirectory=\{runDir\} onchooserundirectory=\{openRunDirPage\}/);
// Nothing resets a stored choice of this computer when a document opens, and
// there is no live preview left to start or stop.
assert.doesNotMatch(readerSource, /setQuartoPreviewMode|setTypstPreviewMode|startLocalExecution|stopLocalExecution|createLocalPreview/);
assert.doesNotMatch(readerSource, /livePreviewOwnsPane|liveServing|liveTargets|liveShown/i);
assert.doesNotMatch(previewSource, /livePreviewOwnsPane/i);
// The switch sits in the top bar and the View menu, and it is the consent.
assert.match(readerSource, /\{#snippet localExecutionControl\(\)\}[\s\S]*?<RunButton phase=\{runPhase\}[\s\S]*?onrun=\{runCode\}[\s\S]*?\{:else if runCodeOffered\}[\s\S]*?role="switch"[\s\S]*?aria-checked=\{localExecution\}[\s\S]*?onclick=\{toggleLocalExecution\}/);
// The switch is offered in the desktop app, for every document this person may
// edit outright (not only suggest) whose format is set to this computer.
assert.match(readerSource, /const runCodeOffered = \$derived\(mayEdit && !suggestOnly && buildsHere && buildPreferences\.backend === "local"\)/);
// There is no confirmation dialog any more.
assert.doesNotMatch(readerSource, /Run code on this computer/);
// The browser makes Markdown and Quarto PDFs itself, so no card sends the
// author to a local tool for one.
assert.doesNotMatch(readerSource, /pdfNeedsLocalTool|pdfNeedsLocalExecution|PDF needs/);
// A document nobody approved for execution is drawn by the browser, whatever
// the stored choice for its format says. The condition used to carry a
// `typeof` guard, because the only way to test it was to slice it out of the
// component into a context that had never declared the name; it is an argument
// now.
assert.match(previewSource, /const explicitRun = format === "quarto" \|\| format === "typst";[\s\S]*?const build = !explicitRun && current\.localExecution \? current\.buildPreferences : \{ \.\.\.current\.buildPreferences, backend: "browser" \};/);
// Quarto never renders on this computer from the preview, and nothing there
// shares results any more: that happens from the Run action.
assert.doesNotMatch(previewSource, /shareRun|runDirectoryReady/);
// A Quarto document with code says what produces the real output.
assert.match(readerSource, /Press Run code to run it on this computer/);
// A Typst draft names a collaborator's run in the diagnostics, since it has no draft line for it.
assert.match(readerSource, /sourceFormat === "typst" && runResults\?\.calepin && !ownResults \? \{ severity: "info", message: runResults\.note \}/);
// The paged controls are the preview header's, and the frame is what says
// what they should read: a zoom the frame could not honour -- a pane too
// narrow for 150% -- must not leave the header claiming it did.
assert.match(readerSource, /case "viewer-state":[\s\S]*?viewerView = message\.drawn[\s\S]*?: null;/);
assert.match(readerSource, /tell\(\{ type: "viewer-scale", mode \}\)/);
assert.match(readerSource, /tell\(\{ type: "viewer-tool", tool: next \}\)/);
// Preview controls are shown for viewer state, downloads, or an available
// popout. Only non-compact PDF previews offer the popout.
assert.match(readerSource, /const popoutAvailable = \$derived\(!compact && framePath === "pdf"\)/);
assert.match(readerSource, /\{#snippet previewControls\(\)\}\s*\{#if viewerView \|\| previewDownloads\.length \|\| popoutAvailable\}/);
const viewerSource = englishSource(await readFile(new URL("../../src/entries/viewer.js", import.meta.url), "utf8"));
// Nothing of the frame's own is drawn over the page any more.
assert.doesNotMatch(viewerSource, /createToolbar/);
assert.match(viewerSource, /type: "viewer-state"[\s\S]*?readerOrigin/);
// The frame answers the window that spoke to it, never "*".
assert.doesNotMatch(viewerSource, /parent\.postMessage\([\s\S]*?"\*"\)/);

const frameSource = englishSource(await readFile(new URL("../../src/agent/frame.js", import.meta.url), "utf8"));
assert.match(frameSource, /librepaper-flow img \{[\s\S]*?max-width: 100%;[\s\S]*?height: auto;/);

// A known empty main file is distinct from the pre-hydration placeholder: it
// clears the old payload/export and paints an explicit empty state.
assert.match(previewSource, /if \(!String\(source\.texts\?\.\[source\.main\] \?\? ""\)\.trim\(\)\) \{/);
assert.match(previewSource, /framePreview\.clear\?\.\(\);[\s\S]*?onEmpty\(\);/);
// An empty document settles the preview. The waiting display gives way to a
// cover of the Reader's, which works over the PDF viewer too, since that frame
// ignores an html message.
assert.match(readerSource, /!failedBeforeRender && !painted\.state\.empty/);
assert.match(readerSource, /cover=\{painted\.state\.empty \? emptyCover : waitingUp \? waitingCover : undefined\}/);
// The Run directory is a dialog over the page, not a pane in the preview.
assert.doesNotMatch(readerSource, /runDirectoryCover/);
assert.match(readerSource, /\{:else if shown\.document && failedBeforeRender\}/);
assert.match(readerSource, /\{:else if shown\.document && noCompiler\}/);
assert.match(readerSource, /<Modal open=\{runDirPageOpen\}[^>]*>\s*<RunDirectoryPrompt [^>]*\{\.\.\.shareProps\}/);
assert.match(readerSource, /onEmpty: \(\) => \{\s*painted\.reset\(\{ empty: true \}\);\s*renderStatus\.resetFailure\(\);\s*\}/);
assert.doesNotMatch(previewSource, /This document is empty/);
assert.doesNotMatch(readerSource, /project-folder|ProjectFolderSetting/);
// HTML/PDF output format choice for markdown and quarto in View menu.
assert.match(menusSource, /\{@const selectableFormat = \["latex", "typst", "markdown", "quarto"\]\.includes\(outputs\.displayedFormat\)\}/);
assert.match(readerSource, /async function setMarkdownOutput\(format\)/);
