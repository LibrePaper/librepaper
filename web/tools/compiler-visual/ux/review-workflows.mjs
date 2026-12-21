const rows = [
  {
    id: "review-markdown-smart-apostrophe-tail",
    format: "markdown",
    body: "The cat doesn't like rain.",
    expected: "The cat doesn't like snow.",
    async run(env) {
      await env.select("rain");
      await env.type("snow");
    },
  },
  {
    id: "review-markdown-cross-markup-selection",
    format: "markdown",
    body: "Alpha plain **bold** omega.",
    expected: "Alpha revised omega.",
    async run(env) {
      await env.select("plain bold");
      await env.page.keyboard.insertText("revised");
    },
  },
  {
    id: "review-markdown-format-edge",
    format: "markdown",
    body: "Alpha **bold** tail.",
    expected: "Alpha **bold**X tail.",
    async run(env) {
      await env.select("bold", 4, 4);
      await env.type("X");
    },
  },
  {
    id: "review-markdown-tab-second-list-item",
    format: "markdown",
    body: "- First\n- Second",
    expected: "- First\n  - Second",
    async run(env) {
      await env.select("Second", 0, 0);
      await env.key("Tab");
    },
  },
  {
    id: "review-markdown-smart-dash-insert-backspace",
    format: "markdown",
    body: "Alpha --- omega.",
    expected: "Alpha X omega.",
    async run(env) {
      await env.select("—", 1, 1);
      await env.type("X");
      await env.key("ArrowLeft");
      await env.key("Backspace");
    },
  },
  {
    id: "review-markdown-edit-link-dialog",
    format: "markdown",
    body: "Read AFTER.",
    expected: "Read [AFTER](https://example.org/revised).",
    async run(env) {
      await env.select("AFTER");
      await env.page.locator('[data-menubar="edit"]').click();
      const item = env.page.locator('[data-scope="menu"][data-part="item"][data-value="link"]:visible');
      await item.waitFor({ timeout: 3000 });
      await item.click();
      await env.page.locator("#insert-dialog").waitFor({ timeout: 3000 });
      const fields = env.page.locator("#insert-dialog input");
      await fields.nth(0).fill("AFTER");
      await fields.nth(1).fill("https://example.org/revised");
      await env.page.getByRole("button", { name: "Insert", exact: true }).last().click();
    },
  },
];

export default rows;
