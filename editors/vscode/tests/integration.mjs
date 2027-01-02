import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { browser, removeTemporary, until } from "../../../web/tests/helpers/browser-driver.mjs";
import { deploymentBinary, startDeployment } from "../../../web/tests/helpers/deployment.mjs";

const repository = resolve(import.meta.dirname, "../../..");
const extension = join(repository, "editors/vscode");
const hostTest = join(extension, "tests/host.cjs");

async function mintDeviceToken(deployment) {
  const headers = { "content-type": "application/json", "x-librepaper-client": "1" };
  const askedResponse = await fetch(new URL("/api/auth/device", deployment.base), {
    method: "POST",
    headers,
    body: "{}",
  });
  const asked = await askedResponse.json();
  assert.equal(askedResponse.status, 200, JSON.stringify(asked));
  const approved = await fetch(new URL("/api/auth/device/approve", deployment.base), {
    method: "POST",
    headers: { ...headers, cookie: deployment.cookie },
    body: JSON.stringify({ user_code: asked.user_code }),
  });
  assert.equal(approved.status, 200, await approved.text());
  const claimedResponse = await fetch(new URL("/api/auth/device/token", deployment.base), {
    method: "POST",
    headers,
    body: JSON.stringify({ device_code: asked.device_code }),
  });
  const claimed = await claimedResponse.json();
  assert.equal(claimedResponse.status, 200, JSON.stringify(claimed));
  assert.match(claimed.token || "", /^lp_/);
  return claimed.token;
}

function codeCommand() {
  return process.env.CODE || process.env.VSCODE || "code";
}

test("VS Code extension host edits converge with the browser", async (t) => {
  const code = codeCommand();
  if (spawnSync(code, ["--version"], { stdio: "ignore" }).status !== 0)
    return t.skip("VS Code code CLI is not installed");
  if (!existsSync(hostTest)) return t.skip("VS Code extension tests are not present");
  const binary = process.env.LIBREPAPER_TEST_BINARY || deploymentBinary();
  if (!existsSync(binary)) return t.skip("set LIBREPAPER_TEST_BINARY to run the deployment acceptance test");

  const deployment = await startDeployment({ label: "vscode_extension", binary });
  if (!deployment || deployment.unavailable) return t.skip(deployment?.unavailable || "deployment unavailable");
  const sandbox = await mkdtemp(join(tmpdir(), "librepaper-vscode-"));
  const profile = join(sandbox, "browser");
  const userData = join(sandbox, "user-data");
  const extensions = join(sandbox, "extensions");
  const phaseFile = join(sandbox, "phase");
  const markerFile = join(sandbox, "marker");
  let page;
  let vscodeProcess;
  try {
    const paper = await deployment.publish({
      title: "VS Code extension acceptance",
      source_format: "markdown",
      source: "# VS Code acceptance\n\nThe browser and VS Code share this source.\n",
    });
    const token = await mintDeviceToken(deployment);
    page = await browser("chromium", profile, 35000 + Math.floor(Math.random() * 10000));
    await page.setCookie(
      "librepaper_session",
      deployment.cookie.slice(deployment.cookie.indexOf("=") + 1),
      deployment.browserBase,
    );
    await page.navigate(new URL(`/docs/${paper.slug}?edit=1`, deployment.browserBase).href);
    await until("browser editor", () =>
      page.evaluate("document.querySelector('.cm-content')?.textContent.includes('share this source')"),
    );

    await writeFile(phaseFile, "browser", "utf8");
    await mkdir(join(userData, "User"), { recursive: true });
    await writeFile(join(userData, "User/settings.json"), JSON.stringify({ "librepaper.binaryPath": binary }));
    const args = [
      `--extensionDevelopmentPath=${extension}`,
      `--extensionTestsPath=${hostTest}`,
      `--user-data-dir=${userData}`,
      `--extensions-dir=${extensions}`,
      "--disable-extensions",
      "--wait",
      "--disable-gpu",
      "--disable-workspace-trust",
    ];
    vscodeProcess = spawn(code, args, {
      cwd: repository,
      env: {
        ...process.env,
        LIBREPAPER_SERVER: deployment.base,
        LIBREPAPER_TOKEN: token,
        LIBREPAPER_VSCODE_SLUG: paper.slug,
        LIBREPAPER_VSCODE_PHASE: phaseFile,
        LIBREPAPER_VSCODE_MARKER: markerFile,
        LIBREPAPER_TEST_BINARY: binary,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    vscodeProcess.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    vscodeProcess.stderr.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    const marker = async () => {
      let value = "";
      try {
        value = await readFile(markerFile, "utf8");
      } catch {}
      if (value.startsWith("error")) throw new Error(value + output);
      return value;
    };
    await until("VS Code ready", async () => (await marker()).startsWith("ready\n"), 90000);

    await until(
      "VS Code joined",
      () => page.evaluate(`!!document.querySelector(".cm-editor .loro-cursor")`),
      10000,
    );
    const point = await page.evaluate(`(() => {
      const line = [...document.querySelectorAll(".cm-line")].find(el => el.textContent.includes("share this source"));
      const rect = line.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page.command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    }
    await page.command("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "End",
      code: "End",
      windowsVirtualKeyCode: 35,
    });
    await until(
      "editor focus",
      () => page.evaluate(`document.activeElement.classList.contains("cm-content")`),
      3000,
    );
    await page.command("Input.insertText", { text: " Browser contribution" });
    await until("browser contribution", () =>
      page.evaluate("document.querySelector('.cm-content')?.textContent.includes('Browser contribution')"),
    );
    await until("VS Code completion", async () => (await marker()).startsWith("done\n"), 90000);
    await until(
      "VS Code edit in browser",
      () => page.evaluate("document.querySelector('.cm-content')?.textContent.includes('VS Code contribution')"),
      30000,
    );
    await until(
      "signed-in caret in browser",
      () => page.evaluate(`!!document.querySelector(".cm-editor .loro-cursor")`),
      10000,
    );
    const comments = await page.evaluate(`fetch("/api/documents/${paper.slug}/comments").then(res => res.json())`);
    assert.ok(comments.comments.some((item) => item.body === "VS Code integration comment"));

    await writeFile(phaseFile, "quit", "utf8");
    const exit =
      vscodeProcess.exitCode !== null
        ? { code: vscodeProcess.exitCode, signal: vscodeProcess.signalCode }
        : await new Promise((resolveExit, reject) => {
            const timer = setTimeout(() => reject(new Error(`VS Code did not exit: ${output}`)), 30000);
            vscodeProcess.once("error", reject);
            vscodeProcess.once("close", (codeValue, signal) => {
              clearTimeout(timer);
              resolveExit({ code: codeValue, signal });
            });
          });
    assert.equal(exit.code, 0, `VS Code extension host failed (${exit.signal}): ${output}`);
    await until(
      "caret cleared on shutdown",
      () => page.evaluate(`!document.querySelector(".cm-editor .loro-cursor")`),
      10000,
    );
  } finally {
    if (vscodeProcess && vscodeProcess.exitCode === null && vscodeProcess.signalCode === null)
      vscodeProcess.kill("SIGKILL");
    await page?.close().catch(() => {});
    await deployment.stop();
    removeTemporary(profile);
    await rm(sandbox, { recursive: true, force: true });
  }
});
