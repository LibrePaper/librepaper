// Which git addresses the page will send to the desktop app: https, ssh and
// scp-like, with no password in them.
import assert from "node:assert/strict";
import { remoteUrlProblem, repositoryIdentity } from "../../src/lib/git-url.js";

for (const good of [
  "https://github.com/you/paper.git",
  "  https://gitlab.com/group/sub/paper.git  ",
  "https://token@github.com/you/paper.git",
  "ssh://git@github.com/you/paper.git",
  "ssh://git@example.org:2222/you/paper.git",
  "git@github.com:you/paper.git",
  "deploy.user@git.example.org:srv/paper",
]) {
  assert.equal(remoteUrlProblem(good), "", `${good} is an address`);
}

// A password is refused before anything is sent.
assert.match(remoteUrlProblem("https://you:secret@github.com/you/paper.git"), /password/);
assert.match(remoteUrlProblem("ssh://git:secret@example.org/paper.git"), /password/);

// So is everything that is not one of the three forms.
assert.match(remoteUrlProblem(""), /Enter an address/);
assert.match(remoteUrlProblem("   "), /Enter an address/);
assert.match(remoteUrlProblem("http://example.org/paper.git"), /https:\/\/ or ssh:\/\//);
assert.match(remoteUrlProblem("git://example.org/paper.git"), /https:\/\/ or ssh:\/\//);
assert.match(remoteUrlProblem("file:///home/you/paper"), /https:\/\/ or ssh:\/\//);
assert.match(remoteUrlProblem("/home/you/paper"), /https:\/\/ or ssh:\/\//);
assert.match(remoteUrlProblem("github.com:you/paper.git"), /https:\/\/ or ssh:\/\//);
assert.match(remoteUrlProblem("git@github.com"), /user@host:path/);
assert.match(remoteUrlProblem("git@:paper"), /user@host:path/);
assert.match(remoteUrlProblem("git@github.com:"), /user@host:path/);
assert.match(remoteUrlProblem("-oProxyCommand=x"), /dash/);
assert.match(remoteUrlProblem("https://example.org/a b"), /space/);
assert.match(remoteUrlProblem("https://"), /valid address/);
assert.match(remoteUrlProblem(`https://example.org/${"a".repeat(2100)}`), /too long/);

console.log("git-url: the forms accepted, and a password or anything else refused");

// What the Git panel names the connected repository: a remote's path, host and
// web page, or a folder's name and path.
const remoteOf = (url) => ({ connected: true, url, branch: "main" });
const localOf = (path) => ({ connected: true, local: true, path, branch: "main" });

assert.deepEqual(repositoryIdentity(remoteOf("https://github.com/me/paper.git")), {
  name: "me/paper",
  detail: "github.com",
  full: "https://github.com/me/paper.git",
  href: "https://github.com/me/paper",
  icon: "github",
  local: false,
});
assert.deepEqual(repositoryIdentity(remoteOf("git@github.com:me/paper.git")), {
  name: "me/paper",
  detail: "github.com",
  full: "git@github.com:me/paper.git",
  href: "https://github.com/me/paper",
  icon: "github",
  local: false,
});
assert.deepEqual(repositoryIdentity(remoteOf("ssh://git@gitlab.example.org:2222/team/paper.git")), {
  name: "team/paper",
  detail: "gitlab.example.org",
  full: "ssh://git@gitlab.example.org:2222/team/paper.git",
  href: "https://gitlab.example.org/team/paper",
  icon: "git-fork",
  local: false,
});
// An SSH alias names no web page, so there is no link.
assert.deepEqual(repositoryIdentity(remoteOf("git@github-work:me/paper.git")), {
  name: "me/paper",
  detail: "github-work",
  full: "git@github-work:me/paper.git",
  href: "",
  icon: "git-fork",
  local: false,
});
// A token in an https address never reaches the link or the host.
const tokened = repositoryIdentity(remoteOf("https://token@github.com/me/paper.git"));
assert.equal(tokened.href, "https://github.com/me/paper");
assert.equal(tokened.detail, "github.com");

// A folder is named by its last segment, whatever the separator.
assert.deepEqual(repositoryIdentity(localOf("/home/me/paper/")), {
  name: "paper",
  detail: "/home/me/paper/",
  full: "/home/me/paper/",
  href: "",
  icon: "folder",
  local: true,
});
assert.equal(repositoryIdentity(localOf("C:\\Users\\me\\paper")).name, "paper");

// Anything unreadable is its own name, with nothing else.
const unreadable = repositoryIdentity(remoteOf("not an address"));
assert.equal(unreadable.name, "not an address");
assert.equal(unreadable.detail, "");
assert.equal(unreadable.href, "");
assert.equal(repositoryIdentity(null).local, false);
