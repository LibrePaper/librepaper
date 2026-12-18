# Connecting an agent to a LibrePaper project

## Which route to use

- **Owner:** the connector, or a token for scripts and sync.
- **Collaborator (not the owner):** your share link, with `librepaper mcp --link`, below. Or ask the owner for a token if you want a separately named, separately revocable agent.

## The connector (the main way)

For any client that supports remote MCP, such as claude.ai, Claude Desktop, ChatGPT and Claude Code, recommend the connector. It needs no token in the chat, and the owner approves it in LibrePaper.

1. The owner opens the project's Agent panel, then the Connect tab, and copies the URL under **Connect an app**: `https://<server>/mcp/<slug>`.
2. Add the URL to the app as a remote MCP server or custom connector:
   - claude.ai and Claude Desktop: Settings → Connectors → Add custom connector, and paste the URL.
   - Claude Code: `claude mcp add --transport http librepaper https://<server>/mcp/<slug>`, then run `/mcp` in a session and choose to authenticate. The approval page opens in the browser.
   - ChatGPT (on the web): Plugins → plus button → **Add custom MCP server**, enter a name, paste the URL as **Server URL**, choose **OAuth**, then **I understand and want to continue** and **Create as a plugin**. Install it, then type `@` in a chat and choose it. A workspace admin may need to allow custom MCP servers.
   - Any other app: add the URL as a remote MCP server. The app opens the approval page.
3. A LibrePaper page opens. Sign in if asked, choose the role (Suggest by default) and click Approve.

Only the owner can connect a project, and each project is connected separately: its URL names it. The connection lasts 30 days, renews while the app uses it, and the owner can revoke it in the Connect tab. A chat app (claude.ai, ChatGPT) calls the server from its maker's servers, so the server must be reachable from the internet for it. A coding agent on the owner's computer also works with a server on a local network or Tailscale.

If the app cannot add a remote MCP server, use a token, below.

## Collaborator: your share link

If you are not the owner, you cannot create a token or approve the connector. You can let an agent work as yourself, at the role of the share link you hold. The link must include its key, as the Share panel gives it: `https://<server>/docs/<slug>#k=...`.

1. Sign in on this computer once with `librepaper login`. It prints a code and a URL, and the user approves them in a browser, so hand that step to the user.
2. Register the link with your client, in place of the placeholder:

   ```sh
   claude mcp add librepaper --scope user -- librepaper mcp --link 'https://<server>/docs/<slug>#k=...'
   ```

3. Start a new client session. An MCP server registered mid-session does not appear until then.

The agent works as you, so its edits and comments appear under your name. There is no separate agent entry in the Agent panel. The access ends when the owner revokes the link, or when the sign-in expires after 90 days. The role is the link's role. The desktop app's built-in agent works the same way, without this setup.

## Fallback: a token

Use a token for scripts, sync, or an agent that cannot add a connector.

1. Create a token (section 1 below), then click **Copy connection instructions** in the Agent panel's Connect tab and paste the text into your agent. It is one copy and one paste. Each project has its own token, so you repeat this for each project. The text contains the token and tells the agent to use the skill. If the skill is missing, the paste installs it (`npx skills add LibrePaper/librepaper --skill librepaper --global`, or copies the skill folder into the agent's skills folder). The first paste installs it once per computer. The agent reads the skill directly, so no new session is needed. An agent that cannot install the skill copies it to a temporary folder for that session and gives the user the command to install it.
2. You can copy the same text again later with the copy icon on the token's row. Tokens created before this release have no copy icon; create a new token and revoke the old one to get one.

The token sits in the chat, where the model provider and the chat history can see it.

The steps below (1 to 4) are the MCP route that keeps the token out of the chat, with `read -rs`. They need the `librepaper` command and a new session.

## 1. Get a token

In LibrePaper, open the project, then the Agent panel (the robot icon in the sidebar), then the Connect tab, and click New token. Pick a permission (Read, Comment, Suggest or Edit) and an expiry. You can also name the token (it defaults to "Agent"; comments appear under it), and set an hourly comment limit. Click Create token. Open "Command line and MCP configuration" and click the copy icon next to Token for the bare `lpt_...` string. The owner can copy the token again from its row: the copy icon there copies the connection instructions, which include the token.

## 2. Install the `librepaper` command

The desktop packages (Homebrew, Scoop, Windows installer, .deb, .rpm, Nix) already include it. On a machine without the desktop app:

```sh
curl --proto '=https' --tlsv1.2 -LsSf https://github.com/LibrePaper/librepaper/releases/latest/download/librepaper-installer.sh | sh
```

On macOS with the .dmg, the binary is `/Applications/LibrePaper.app/Contents/MacOS/librepaper` and is not on PATH.

## 3. Register the MCP server once, without a token

```sh
claude mcp add librepaper --scope user -- librepaper mcp
```

Claude Code passes its environment to the stdio servers it starts, so the token never needs to be in a config file.

## 4. Each session: give the token at launch

```sh
# Paste the token; nothing is echoed or kept in shell history
read -rs LIBREPAPER_AGENT_TOKEN && export LIBREPAPER_AGENT_TOKEN
claude
```

- Another token in another shell points the same registration at another project.
- Headless: `claude -p "Comment on the introduction" --allowedTools "mcp__librepaper"`.
- `librepaper mcp` needs only the token, no `--document` flag. The token carries server and project.

## Already in a session without MCP

Run the helper's `connect` command with the token ([agent.md](agent.md), Step 1b). It verifies the token, stores it privately for that project, and works without restarting the client.

## Other clients

- Codex keeps the token in its config: `codex mcp add librepaper --env LIBREPAPER_AGENT_TOKEN="$LIBREPAPER_AGENT_TOKEN" -- librepaper mcp`.
- Any MCP client: run `librepaper mcp` with `LIBREPAPER_AGENT_TOKEN` in its environment.
- No MCP at all: `GET https://<origin>/api/documents/<slug>/tools?schema=full` lists the tools with their full schemas, and `POST https://<origin>/api/documents/<slug>/tools/<name>` calls one. Both take `Authorization: Bearer lpt_...`. The POST body is the tool's arguments.

## When it stops working

A token stops at its expiry, when revoked (trash button in the Agent panel's Connect tab), when the project changes owner, or when the owner's account is blocked or erased. Signing out on one device leaves tokens active. When the owner chooses **Sign out everywhere**, all their existing agent tokens stop working. On a 401, ask the owner for a new token.
