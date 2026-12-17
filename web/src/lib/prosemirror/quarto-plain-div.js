// A div with an id and nothing else, such as `::: {#vid-demo}`. Only the project's metadata can say that `vid` is
// a kind of cross-reference, so the view claims no kind. With or without one the body is Markdown, which can be edited.

const LABEL = /^#[A-Za-z][A-Za-z\d]*-[\w:.-]+$/;
const ONE_VIDEO = /^<video(?=[\s>])(?:(?!<\/?video\b)[\s\S])*<\/video[ \t]*>$/i;

export const isPlainLabel = tokens => tokens.length === 1 && LABEL.test(tokens[0]);

/** A video that is a block of its own is one object with its exact source. */
export const videosAsObjects = blocks => blocks.map(block =>
  block.type === "paragraph" && ONE_VIDEO.test(String(block.attrs?.raw ?? "").trim())
    ? { type: "raw_block", attrs: { value: block.attrs.raw, format: "quarto" } } : block);

const startsWithVideo = node => node.type.name === "paragraph" && /^\s*<video[\s>]/i.test(node.firstChild?.text ?? "");

/** Whether an edit ends in a paragraph of such a div that starts with a video, and may read back as that object without the text beside it. */
export const touchesVideo = (doc, from, to) => [from, to].some(pos => {
  const $pos = doc.resolve(pos);
  return $pos.depth > 1 && $pos.node(-1).attrs.environment === "quarto-div" && startsWithVideo($pos.parent);
});

/** The live block with the parsed object in place of each video that a paragraph break left alone. */
export const withVideos = (live, parsed) => live.type.name !== "container" || live.childCount !== parsed.childCount ? live
  : live.type.create(live.attrs, live.content.content.map((child, index) =>
    startsWithVideo(child) && parsed.child(index).type.name === "raw_block" ? parsed.child(index) : withVideos(child, parsed.child(index))));
