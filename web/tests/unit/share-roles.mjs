import assert from "node:assert/strict";
import test from "node:test";
import { allows, limitedRole } from "../../src/components/reader/share/shared.js";

test("a server that reports only publishers rules all three roles by it", () => {
  assert.equal(allows({ publishers: "nobody" }, "editor"), false);
  assert.equal(allows({ publishers: "nobody" }, "suggester"), false);
  assert.equal(allows({ publishers: "anyone" }, "editor"), true);
});

test("editors and suggesters are ruled by their own descriptions", () => {
  const sharing = { publishers: "anyone", editors: "nobody", suggesters: "anyone", commenters_policy: "anyone" };
  assert.equal(allows(sharing, "editor"), false);
  assert.equal(allows(sharing, "suggester"), true);
  assert.equal(allows({ editors: "nobody" }, "suggester"), false);
  assert.equal(allows({ editors: "nobody", suggesters: "anyone" }, "suggester"), true);
});

test("readers always pass and commenters follow their policy", () => {
  assert.equal(allows({ publishers: "nobody", editors: "nobody" }, "reader"), true);
  assert.equal(allows({ commenters_policy: "nobody" }, "commenter"), false);
  assert.equal(allows({ publishers: "nobody" }, "commenter"), true);
});

test("only an allowlist limits an editor or suggester link", () => {
  const sharing = { editors: "an allowlist of 3 entries", suggesters: "anyone" };
  assert.equal(limitedRole(sharing, "editor"), true);
  assert.equal(limitedRole(sharing, "suggester"), false);
  assert.equal(limitedRole({ editors: "an allowlist of 1 entry" }, "suggester"), true);
  assert.equal(limitedRole({ publishers: "an allowlist of 2 entries" }, "editor"), true);
  assert.equal(limitedRole(sharing, "commenter"), false);
  assert.equal(limitedRole(sharing, "reader"), false);
  assert.equal(limitedRole(null, "editor"), false);
});

test("link_roles wins over the descriptions when the server sends it", () => {
  const sharing = {
    editors: "an allowlist of 2 entries",
    suggesters: "nobody",
    link_roles: {
      editor: { available: true, limited: false },
      suggester: { available: true, limited: false },
    },
  };
  assert.equal(limitedRole(sharing, "editor"), false);
  assert.equal(allows(sharing, "suggester"), true);
  assert.equal(limitedRole(sharing, "suggester"), false);

  const ruled = { editors: "anyone", link_roles: { editor: { available: false, limited: true } } };
  assert.equal(allows(ruled, "editor"), false);
  assert.equal(limitedRole(ruled, "editor"), true);
});

test("a role without link_roles entry keeps the description fallback", () => {
  const sharing = { editors: "an allowlist of 2 entries", suggesters: "nobody", link_roles: { editor: { available: true, limited: true } } };
  assert.equal(limitedRole(sharing, "suggester"), false);
  assert.equal(allows(sharing, "suggester"), false);
});
