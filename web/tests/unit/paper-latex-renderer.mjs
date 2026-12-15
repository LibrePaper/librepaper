import assert from "node:assert/strict";
import { createLatexPaperRenderer, latexmlBody, latexmlTitle } from "../../src/lib/paper/latex-renderer.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup() {
  /** @type {{ tree: any, resolve: (v: any) => void, reject: (e: any) => void }[]} */
  const calls = [];
  const compile = (tree) => new Promise((resolve, reject) => calls.push({ tree, resolve, reject }));
  const timers = [];
  const setTimer = (fn, ms) => timers.push({ fn, ms, live: true }) - 1;
  const clearTimer = (id) => { if (timers[id]) timers[id].live = false; };
  const fire = () => {
    const live = timers.filter((item) => item.live);
    assert.equal(live.length, 1, "exactly one live timer");
    live[0].live = false;
    live[0].fn();
  };
  // A fake clock: a test moves `clock.t` forward while a compile is pending.
  const clock = { t: 0 };
  const renderer = createLatexPaperRenderer({ compile, setTimer, clearTimer, now: () => clock.t });
  return { calls, clock, timers, fire, renderer };
}

const page = (inner) => `<html><head><style>x{}</style></head><body><article class="ltx_document ltx_authors_1line">${inner}</article></body></html>`;
const tree = { main: "main.tex", texts: { "main.tex": "orig", "a.tex": "A" }, assets: {} };
const ok = (html) => ({ html, diagnostics: [] });
const sources = (calls) => calls.map((call) => call.tree.texts["main.tex"]);

// Nothing is ready before a compile.
{
  const { renderer } = setup();
  assert.equal(renderer.render("k"), "");
}

// The first job with a whole compiles once, then every key renders.
{
  const { calls, fire, renderer } = setup();
  let updates = 0;
  renderer.prepare({
    tree,
    fragments: [{ key: "k1", source: "s1" }, { key: "k2", source: "s2" }],
    whole: { source: "WHOLE", split: () => new Map([["k1", "<p>1</p>"], ["k2", "<p>2</p>"]]) },
  }, () => updates++);
  assert.equal(calls.length, 0, "debounced");
  fire();
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].tree.texts["main.tex"], "WHOLE");
  assert.equal(calls[0].tree.texts["a.tex"], "A");
  calls[0].resolve(ok(page("<p>whole</p>")));
  await tick();
  assert.equal(renderer.render("k1"), "<p>1</p>");
  assert.equal(renderer.render("k2"), "<p>2</p>");
  assert.ok(updates >= 1);

  // A later job with one miss compiles that fragment alone.
  const before = renderer.render("k1");
  renderer.prepare({
    tree,
    fragments: [{ key: "k1", source: "s1" }, { key: "k2", source: "s2" }, { key: "k3", source: "s3" }],
    whole: { source: "WHOLE2", split: () => { throw new Error("not used"); } },
  }, () => updates++);
  fire();
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].tree.texts["main.tex"], "s3");
  calls[1].resolve(ok(page("<p>3</p>")));
  await tick();
  assert.equal(renderer.render("k3"), "<p>3</p>");
  assert.equal(renderer.render("k1"), before);
  assert.equal(renderer.render("k2"), "<p>2</p>");
}

// Two prepares within the delay run only the second job.
{
  const { calls, fire, renderer } = setup();
  renderer.prepare({ tree, fragments: [{ key: "a", source: "sa" }], whole: null });
  renderer.prepare({ tree, fragments: [{ key: "b", source: "sb" }], whole: null });
  fire();
  await tick();
  assert.deepEqual(sources(calls), ["sb"]);
  calls[0].resolve(ok(page("B")));
  await tick();
  assert.equal(renderer.render("b"), "B");
  assert.equal(renderer.render("a"), "");
}

// A newer job during a running compile: the running result is kept, the
// newest job runs next, and the stale job's remaining work never does.
{
  const { calls, fire, renderer } = setup();
  renderer.prepare({ tree, fragments: [{ key: "a", source: "sa" }, { key: "b", source: "sb" }], whole: null });
  fire();
  await tick();
  assert.deepEqual(sources(calls), ["sa"]);
  renderer.prepare({ tree, fragments: [{ key: "c", source: "sc" }, { key: "a", source: "sa" }], whole: null });
  fire();
  await tick();
  assert.equal(calls.length, 1, "still one compile at a time");
  calls[0].resolve(ok(page("A")));
  await tick();
  assert.equal(renderer.render("a"), "A");
  assert.deepEqual(sources(calls), ["sa", "sc"], "b of the stale job never compiles");
  calls[1].resolve(ok(page("C")));
  await tick();
  assert.equal(renderer.render("c"), "C");
  assert.equal(calls.length, 2);
  assert.equal(renderer.render("b"), "");
}

// A compile with no page, or one that throws, is cached as empty and not retried.
{
  const { calls, fire, renderer } = setup();
  const warns = [];
  const original = console.warn;
  console.warn = (...args) => warns.push(args.join(" "));
  try {
    const job = { tree, fragments: [{ key: "bad", source: "sb" }, { key: "boom", source: "sx" }], whole: null };
    renderer.prepare(job);
    fire();
    await tick();
    calls[0].resolve({ html: "", diagnostics: [{ severity: "error" }] });
    await tick();
    calls[1].reject(new Error("exploded"));
    await tick();
    assert.equal(renderer.render("bad"), "");
    assert.equal(renderer.render("boom"), "");
    renderer.prepare(job);
    fire();
    await tick();
    assert.equal(calls.length, 2, "not retried");
    assert.equal(warns.length, 1);
  } finally {
    console.warn = original;
  }
}

// Error diagnostics alone do not fail a compile that gave a page.
{
  const { calls, fire, renderer } = setup();
  renderer.prepare({ tree, fragments: [{ key: "warned", source: "sw" }], whole: null });
  fire();
  await tick();
  calls[0].resolve({ html: page("<p>kept</p>"), diagnostics: [{ severity: "error" }] });
  await tick();
  assert.equal(renderer.render("warned"), "<p>kept</p>");
}

// A Superseded rejection leaves no entry and no warning.
{
  const { calls, fire, renderer } = setup();
  const warns = [];
  const original = console.warn;
  console.warn = (...args) => warns.push(args.join(" "));
  try {
    const job = { tree, fragments: [{ key: "s", source: "ss" }], whole: null };
    renderer.prepare(job);
    fire();
    await tick();
    calls[0].reject(Object.assign(new Error("Preview superseded"), { name: "Superseded" }));
    await tick();
    assert.equal(renderer.render("s"), "");
    assert.equal(warns.length, 0);
    renderer.prepare(job);
    fire();
    await tick();
    assert.equal(calls.length, 2, "a dropped result is compiled again");
  } finally {
    console.warn = original;
  }
}

// clear empties the cache and cancels the pending timer.
{
  const { calls, timers, fire, renderer } = setup();
  renderer.prepare({ tree, fragments: [{ key: "a", source: "sa" }], whole: null });
  fire();
  await tick();
  calls[0].resolve(ok(page("A")));
  await tick();
  assert.equal(renderer.render("a"), "A");
  renderer.prepare({ tree, fragments: [{ key: "z", source: "sz" }], whole: null });
  renderer.clear();
  assert.equal(renderer.render("a"), "");
  assert.equal(timers.filter((item) => item.live).length, 0);
}

// latexmlBody takes the article's inside and drops styles and scripts.
{
  const html = '<html><head><style>h{}</style></head><body><script>1</script><article class="ltx_document x"><style>p{}</style><h1 class="ltx_title ltx_title_document">T</h1><p>Hi</p><script>2</script></article></body></html>';
  assert.equal(latexmlBody(html), "<p>Hi</p>");
  assert.equal(latexmlBody("<body><style>a{}</style><p>B</p></body>"), "<p>B</p>");
}

// The title header (title, authors with nested divs, dates) is dropped from the body and returned by latexmlTitle.
const header = '<h1 class="ltx_title ltx_title_document">T</h1>\n<div class="ltx_authors"><span class="ltx_creator"><div class="ltx_role">Ann</div></span></div>\n<div class="ltx_dates">2026</div>';
const bodyHtml = '<div class="ltx_para"><p class="ltx_p">Hi</p></div>';
{
  assert.equal(latexmlBody(page(`${header}\n${bodyHtml}`)), bodyHtml);
  assert.equal(latexmlTitle(page(`${header}\n${bodyHtml}`)), `<header class="title-block">${header}</header>`);
  assert.equal(latexmlTitle(page(bodyHtml)), "");
  assert.equal(latexmlTitle(page('<div class="ltx_authors">A</div>')), "", "no h1, no title");
}

// A fragment with title: true stores the page's title header, not its body.
{
  const { calls, fire, renderer } = setup();
  renderer.prepare({ tree, fragments: [{ key: "t", source: "st", title: true }], whole: null });
  fire();
  await tick();
  calls[0].resolve(ok(page(`${header}\n${bodyHtml}`)));
  await tick();
  assert.equal(renderer.render("t"), `<header class="title-block">${header}</header>`);
}

// Before any compile is timed, the wait is the full delay.
{
  const { timers, renderer } = setup();
  renderer.prepare({ tree, fragments: [{ key: "a", source: "sa" }], whole: null });
  assert.equal(timers[timers.length - 1].ms, 300);
}

// Fast fragment compiles (50 ms) shorten the wait to about their duration.
{
  const { calls, clock, timers, fire, renderer } = setup();
  renderer.prepare({ tree, fragments: [{ key: "a", source: "sa" }], whole: null });
  fire();
  await tick();
  clock.t += 50;
  calls[0].resolve(ok(page("A")));
  await tick();
  renderer.prepare({ tree, fragments: [{ key: "b", source: "sb" }], whole: null });
  const wait = timers[timers.length - 1].ms;
  assert.ok(wait >= 40 && wait < 100, `fast compiles wait ${wait}`);
}

// Slow fragment compiles (1200 ms) keep the wait at the full delay.
{
  const { calls, clock, timers, fire, renderer } = setup();
  renderer.prepare({ tree, fragments: [{ key: "a", source: "sa" }], whole: null });
  fire();
  await tick();
  clock.t += 1200;
  calls[0].resolve(ok(page("A")));
  await tick();
  renderer.prepare({ tree, fragments: [{ key: "b", source: "sb" }], whole: null });
  assert.equal(timers[timers.length - 1].ms, 300);
}

// A whole-document compile does not move the estimate.
{
  const { calls, clock, timers, fire, renderer } = setup();
  renderer.prepare({ tree, fragments: [{ key: "a", source: "sa" }], whole: null });
  fire();
  await tick();
  clock.t += 50;
  calls[0].resolve(ok(page("A")));
  await tick();
  // Four misses exceed WHOLE_MISSES, so this job compiles the whole document.
  const keys = ["w1", "w2", "w3", "w4"];
  renderer.prepare({
    tree,
    fragments: keys.map((key) => ({ key, source: `s${key}` })),
    whole: { source: "WHOLE", split: () => new Map(keys.map((key) => [key, `<p>${key}</p>`])) },
  });
  fire();
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].tree.texts["main.tex"], "WHOLE");
  clock.t += 1200;
  calls[1].resolve(ok(page("whole")));
  await tick();
  renderer.prepare({ tree, fragments: [{ key: "z", source: "sz" }], whole: null });
  const wait = timers[timers.length - 1].ms;
  assert.ok(wait >= 40 && wait < 100, `whole compile moved the wait to ${wait}`);
}

// `has` tells whether a source is cached, including an empty entry from a failed compile.
{
  const { calls, fire, renderer } = setup();
  const job = { tree, fragments: [{ key: "h1", source: "sh1" }, { key: "h2", source: "sh2" }], whole: null };
  assert.equal(renderer.has("h1"), false);
  renderer.prepare(job);
  fire();
  await tick();
  assert.equal(renderer.has("h1"), false, "still pending");
  calls[0].resolve(ok(page("<p>one</p>")));
  await tick();
  assert.equal(renderer.has("h1"), true);
  calls[1].resolve({ html: "", diagnostics: [{ severity: "error" }] });
  await tick();
  assert.equal(renderer.has("h2"), true, "a failed compile is held as empty");
  assert.equal(renderer.render("h2"), "");
  renderer.clear();
  assert.equal(renderer.has("h1"), false, "cleared");
  assert.equal(renderer.has("h2"), false, "cleared");
}

console.log("ok");
