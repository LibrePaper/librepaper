# LibrePaper. `make` builds the single static binary into dist/.
#
# The application crate provides the server and CLI. The web app in web/ is
# Svelte, bundled by Vite and installed by Bun. The binary embeds the web build
# (from web/dist) and serves it. Browser WASM renderers are separate pinned
# inputs fetched into web/wasm, web/fonts and web/glue and published to the asset
# mirror for browsers (web/glue is not on the mirror).

# Recipes see every make variable in their environment.
export

BIN     := dist/librepaper
PREFIX  ?= $(HOME)/.local
BINDIR  ?= $(PREFIX)/bin
DESTDIR ?=
# The cargo profile for the server and desktop builds. The demo targets set
# it to demo, which skips LTO.
CARGO_PROFILE ?= release
# The browser renderers, fetched into web/wasm (not embedded in the binary):
# tests read them, and tools/assets/mirror publish sends them to the asset mirror.
WASM    := web/wasm/markdown.wasm
ORG     := web/wasm/org.wasm
BIB     := web/wasm/bibliography.wasm
CITES   := web/wasm/citations.wasm
# Fetched, not built: see assets.lock and the pinned inputs section below.
TYPST   := web/wasm/typst.wasm
TYPST_SYNTAX := web/wasm/typst-syntax.wasm
WEAVON  := web/wasm/weavon.wasm
HARPER  := web/wasm/harper.wasm
PAGE    := web/wasm/page.wasm
TEXYON  := web/wasm/texyon.wasm
TEXYON_PACK := web/wasm/texyon-pack.tar.gz
# The Visual compilers' files, fetched like the rest. Preview and Visual share one
# compiler file per format. Quarto comes from wasm-upstream; the LaTeXML files come from
# their own small release of wasm-latex, apart from the LaTeX release.
QUARTO  := web/wasm/quarto.wasm
LATEXML := web/wasm/latexml.wasm
# The glue is the JavaScript and CSS around the Visual compilers and the document converter: weavon.js
# loads Weavon. The web build reads it from web/glue, and it is not on the asset mirror.
GLUE    := web/glue/quarto.js web/glue/weavon.js web/glue/latexml-glue.json
# The pages. web/dist is entirely a build output, so it is an input to
# nothing: what the pages are built from lives in web/src and web/public.
SHELL_OUT := web/dist/index.html
# The CodeMirror binding, fetched from the fork rather than vendored: see
# assets.lock and docs/dev/loro-codemirror.md. Every fetched file is
# named, not just the entry point: moving the pin to a commit that changes
# only sync.ts must still re-bundle the pages, and listing one file meant it
# did not -- the fetch corrected the file and vite was never asked again.
LCM_DIR := web/vendor/loro-codemirror
LCM     := $(LCM_DIR)/index.ts $(LCM_DIR)/sync.ts $(LCM_DIR)/undo.ts \
           $(LCM_DIR)/awareness.ts $(LCM_DIR)/ephemeral.ts $(LCM_DIR)/utils.ts
# Everything tools/assets/pins.mjs fetch writes; see the pinned inputs section below.
PINNED  := $(WASM) $(ORG) $(BIB) $(CITES) $(TYPST) $(TYPST_SYNTAX) $(WEAVON) $(HARPER) $(PAGE) $(TEXYON) $(TEXYON_PACK) $(QUARTO) $(LATEXML) $(GLUE) $(LCM)
# web/src/site is deliberately not in this list. The marketing page and the
# docs chrome are built by vite.site.config.js into docs/_site, which the
# binary does not embed, and no page under web/pages reaches them. Counting
# them here made a one-line copy change rebuild the application bundle, which
# rewrites every file in web/dist, which build.rs watches -- so editing the
# landing page recompiled the whole crate. The site builds on its own: see the
# site target at the bottom of this file.
# What the web build reads: its tooling, the q2 sources, the glue, and the two
# Visual modules whose digests name the directories it stages. Nothing is compiled
# here; the Visual compilers are release files.
WEB_BUILD := web/bun.lock web/tools/vendor-katex.mjs web/tools/vendor-mermaid.mjs web/tools/compress-shell.mjs web/tests/unit/vocabulary.js
WEB_BUILD += web/tools/compiler-visual/vite.mjs web/tools/compiler-visual/assets.mjs \
             $(filter-out %.md,$(wildcard web/tools/q2/*)) $(GLUE) $(LATEXML) $(QUARTO)
WEB     := $(shell find web/src web/public web/messages web/project.inlang -type f -not -path 'web/src/site/*' -not -path 'web/src/lib/paraglide/*') $(wildcard web/pages/*.html web/package.json web/vite.config.js web/vite.frame.config.js) $(WEB_BUILD)
SOURCES := $(shell find crates -type f -not -path '*/target/*') $(shell find docs/examples -type f) Cargo.toml Cargo.lock .cargo/config.toml assets.lock

.PHONY: help build install desktop test test-web test-web-unit test-web-types test-tools test-rust test-nextest sync-test check fmt cli-reference serve demo demo-run demo-checkout demo-stop demo-wipe demo-desktop demo-desktop-checkout wipe kill clean snapshot web pins site site-serve

help:  ## Display this help screen
	@printf "\033[1mAvailable commands:\033[0m\n\n"
	@grep -hE '^[a-z.A-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-22s\033[0m %s\n", $$1, $$2}' | sort

build: $(BIN)  ## Build dist/librepaper, with the shell embedded

# The desktop app runs the librepaper binary that sits beside it.
install: $(BIN) desktop  ## Build and install librepaper and librepaper-desktop to ~/.local/bin (override PREFIX= or BINDIR=)
	@install -d "$(DESTDIR)$(BINDIR)"
	@install -m 755 "$(BIN)" "$(DESTDIR)$(BINDIR)/librepaper"
	@install -m 755 desktop/target/release/librepaper-desktop "$(DESTDIR)$(BINDIR)/librepaper-desktop"
	@echo "Installed $(DESTDIR)$(BINDIR)/librepaper and $(DESTDIR)$(BINDIR)/librepaper-desktop"

# The desktop shell is its own Cargo workspace. NixOS keeps the WebKitGTK
# libraries out of the default path, so the build runs inside a nix shell there.
desktop: $(BIN)  ## Build the desktop app (desktop/target/release/librepaper-desktop), bundling the CLI
	@triple=$$(rustc -vV | sed -n 's/^host: //p') && \
	ext=$$(case $$triple in *windows*) echo .exe ;; esac) && \
	mkdir -p desktop/binaries && \
	cp $(BIN) desktop/binaries/librepaper-$$triple$$ext && \
	if [ -e /etc/NIXOS ]; then \
		nix-shell -p pkg-config webkitgtk_4_1 gtk3 libsoup_3 glib-networking --run 'cargo build --profile $(CARGO_PROFILE) --manifest-path desktop/Cargo.toml'; \
	else \
		cargo build --profile $(CARGO_PROFILE) --manifest-path desktop/Cargo.toml; \
	fi

# Rebuilt whenever any source or page changes.
$(BIN): $(SOURCES) $(SHELL_OUT) $(wildcard web/editors/*.mjs)
	@mkdir -p $(dir $@)
	@LIBREPAPER_BUILD_BRIDGE=1 cargo build --profile $(CARGO_PROFILE) -p librepaper
	@# Copied beside and renamed over: a server running from the old binary
	@# keeps its file open, which makes an overwrite fail with "text file
	@# busy" while a rename just leaves it holding the old inode.
	@cp target/$(CARGO_PROFILE)/librepaper $@.tmp && mv -f $@.tmp $@
	@size=$$(wc -c < "$@"); echo "$@ ($$((size / 1024 / 1024)) MiB) -- deploys on its own"

# The suite reads the built shell -- a test that asserts a page names its own
# bundle needs that bundle to exist -- so the pages are built first.
test: pins $(SHELL_OUT)  ## Run every check, the web and Rust halves in parallel
	@$(MAKE) --no-print-directory -j4 --output-sync=target test-web test-rust
# Said out loud because a silent green `test` reads as "everything passes", and
# it is not: the browser components and the Postgres-gated cases are both out
# of this target on purpose, and both have hidden real faults while every
# other check was green.
	@echo
	@echo "test: passed -- NOT everything. Still to run:"
	@echo "  tools/test/suite browser                  the components in a real chromium"
	@echo "  tools/dev/db test                         the PostgreSQL-gated cases, in a throwaway container"
	@echo "  make check                                test + browser + deployment scenarios + integration"

# The web and Rust halves do not depend on each other, so `test` runs them side
# by side. Each half can also be run alone.
test-web: pins $(SHELL_OUT) test-web-unit test-web-types test-tools  ## Web checks only: unit and integration tests, svelte-check, tool tests
	@:

# Two web integration tests spawn target/debug/librepaper, so the binary is built
# first. Cargo's lock keeps this from racing the Rust half, and the build is a
# no-op once nextest has built it.
test-web-unit: pins $(SHELL_OUT)
	@cargo build -p librepaper --quiet
	@cd web && bun run check

test-web-types: pins $(SHELL_OUT)
	@cd web && bun run check:types

test-tools: pins $(SHELL_OUT)
	@cd tools/pm && bun install --frozen-lockfile --silent
	@node --test 'web/tools/*.test.mjs' 'tools/**/*.test.mjs'

# The crate embeds web/dist, which is why this waits for the pages. Clippy runs
# before the tests so a lint error fails fast.
test-rust: pins $(SHELL_OUT)  ## Rust checks only: rustfmt, clippy, nextest
	@cargo fmt --check
	@cargo clippy --workspace --all-targets -- -D warnings
	@$(MAKE) --no-print-directory test-nextest

# Keep runner discovery separate from runner execution: a failing nextest run
# is a test failure, not a reason to retry with a runner that can hide it.
# nextest runs each case in its own process, so one crate's failure does not
# abandon the crates after it and a hung case is named rather than waited on.
# It is not required: `cargo test` still runs everything, just more slowly and
# only up to the first crate that fails.
# Tests make temp files, and some fsync them. On a disk-backed /tmp the parallel
# fsyncs queue behind each other and the suite takes about 7x longer, so the
# temp dir goes to tmpfs when there is one. An explicit TMPDIR wins.
test-nextest:
	@if [ -z "$${TMPDIR:-}" ] && [ -d /dev/shm ] && [ -w /dev/shm ]; then export TMPDIR=/dev/shm; fi; \
	if command -v cargo-nextest >/dev/null; then \
		cargo nextest run --workspace; \
	else \
		echo "cargo-nextest not installed (cargo install cargo-nextest); using cargo test"; \
		cargo test --workspace; \
	fi

# One command that means what a green `test` looks like it means. The binary is
# built first and handed to the browser suite, because a browser test that
# drives it skips when it is missing. The deployment scenarios need docker for
# a throwaway PostgreSQL, and so do the web integration tests that drive a
# deployment. The other Postgres cases stay out: they take long.
# Run `tools/dev/db test`.
check: test $(BIN)  ## Run the test suite, the browser components and the deployment scenarios
	@LIBREPAPER_BROWSER_REQUIRE_DB=1 LIBREPAPER_TEST_BINARY="$(CURDIR)/$(BIN)" tools/test/suite browser
	@LIBREPAPER_TEST_BINARY="$(CURDIR)/$(BIN)" tools/test/suite e2e
	@LIBREPAPER_TEST_BINARY="$(CURDIR)/$(BIN)" tools/test/suite integration

# Not part of `test`: it needs Docker. It drives the built binary, so the
# binary is built first, wherever CARGO_TARGET_DIR puts it.
sync-test:  ## Run the librepaper push and pull end-to-end test against a throwaway PostgreSQL
	@cargo build -p librepaper
	@LIBREPAPER_TEST_BINARY="$${LIBREPAPER_TEST_BINARY:-$(abspath $(or $(CARGO_TARGET_DIR),target))/debug/librepaper}" tools/dev/db sync-test

fmt:  ## Format every crate
	@cargo fmt

cli-reference: pins $(SHELL_OUT)  ## Regenerate the agent skill's CLI reference from the clap definitions
	env -u LIBREPAPER_SERVER -u LIBREPAPER_TOKEN -u LIBREPAPER_AGENT_TOKEN cargo run -q -p librepaper -- help-markdown > skills/librepaper/references/cli-reference.md

# Release builds are described in .github/workflows/release.yml and run when a
# v* tag is pushed. This does the same thing locally, without tagging.
snapshot: pins $(SHELL_OUT)
	@cargo build --release -p librepaper
	@echo "target/release/librepaper"

clean:  ## Remove build output
	@rm -rf dist target/release/librepaper web/dist web/node_modules

# These match the native development configs, which hold the server
# settings; edit both together. The port is fixed because the GitHub OAuth
# app's callback URL names it. The static site is a second server on a second
# port: a directory of files with no application behind it, and the
# application is what the Sign in button on it points at.
PORT       := 8081
SITE_PORT  := 8082
DATA       := librepaper-data
CONFIG_ORIGIN := $(origin CONFIG)
CONFIG     ?= tools/dev/dev.toml
DEV_CONFIGS := $(abspath tools/dev/dev.toml tools/dev/dev-oauth.toml)
CONFIG_IS_DEV := $(if $(filter $(DEV_CONFIGS),$(abspath $(CONFIG))),yes)
CONFIG_WAS_SUPPLIED := $(if $(filter undefined,$(CONFIG_ORIGIN)),,yes)
OPEN ?= 1

# Only the shipped development configs use this Makefile's Docker database and
# loopback settings. A custom config owns its settings and inherits the caller's
# environment unchanged.
serve: $(BIN)  ## Run the server and open it in Firefox (CONFIG=tools/dev/dev.toml)
	@if [ "$(CONFIG_IS_DEV)" = yes ] && [ "$(OPEN)" = 1 ] && command -v firefox >/dev/null; then \
		sleep 1; firefox http://localhost:$(PORT) >/dev/null 2>&1 & \
	fi
	@if [ "$(CONFIG_IS_DEV)" = yes ]; then \
		tools/dev/db dev >/dev/null || exit 1; \
	fi
	@$(BIN) admin serve --config "$(CONFIG)"

kill:  ## Stop a server started with make serve
	@# The bracket stops the pattern from matching this command line itself.
	@pkill -f '[d]ist/librepaper admin serve' && echo "stopped" || echo "nothing to stop"

# Starting over. The local deployment is seeded state and nothing else -- the
# accounts, the five example copies per account and the CRDT history behind
# them -- so the way out of a document the current code cannot read is to
# throw it away rather than to migrate it. That is what an unreleased
# substrate change leaves behind: the documents in a deploy from before the
# swap are encoded for the engine that was replaced, and the reader says so
# ("Invalid magic bytes") instead of opening them.
#
# Dev configs always use the Docker deployment tools/dev/db owns.
wipe:  ## Delete the local deployment -- database and data directory -- and start over
	@if [ "$(CONFIG)" != tools/dev/dev.toml ]; then echo "wipe only supports CONFIG=tools/dev/dev.toml"; exit 1; fi
	@case "$(DATA)" in ""|.|..|/|../*|*/..|*/../*|/*) echo "unsafe DATA path: $(DATA)"; exit 1;; esac
	@$(MAKE) --no-print-directory kill >/dev/null
	@tools/dev/db wipe
	@# The blobs and the session key. The schema comes back from the
	@# migrations on the next start, and the directory with it.
	@rm -rf "$(DATA)"
	@echo "Wiped: database librepaper, $(DATA)/ -- sign in again for a fresh set of examples"

# Use the ordinary sign-in flow: each new account receives five private
# examples and owns its copies. Guest roles come from links created in Share.
#
# A local deploy is a demonstration, so its examples are written with a past:
# three weeks of drafting, so the history panel and the activity calendar have
# something in them the first time they are opened. The operations are real
# and every version opens; only the clock is invented (seed::activity).
# The simulate_activity_days setting in tools/dev/demo/config-oauth.toml controls this:
# 0 gives the honest history of a document published once, and any other
# number overrides the three weeks. It applies to the examples an account is
# given at first sign-in, so changing it means `demo-wipe` and signing in again.
#
# The demo builds dev in a worktree under the git directory (.git/librepaper-demo),
# not in the current checkout, so unfinished work cannot leak into it. DEMO_REF=
# picks another branch or commit. The demo uses the deployment services with an
# image built from that worktree.
# Its named volumes and Compose project are separate from the native dev server.
# Publishing needs sign-in, so `demo` uses SOPS keys when available; otherwise
# it starts without sign-in. CONFIG= may select an explicitly container-ready
# TOML file.
DEMO_KEYS ?= tools/dev/keys.yaml
DEMO_REF ?= dev
# The demo checks the LaTeX release on the public asset mirror, which is the
# one it serves; MIRROR= checks a local mirror or another URL instead (see
# tools/dev/demo/mirror-check). Paths given here are relative to this checkout,
# so the demo worktree gets them as absolute paths on its command line, where
# they also override MAKEFLAGS. A mirror URL passes through unchanged. An
# unsupplied CONFIG is dropped from the environment, where `export` put its default.
DEMO_MIRROR := $(if $(filter http://% https://%,$(MIRROR)),$(MIRROR),$(abspath $(MIRROR)))
DEMO_ARGS   := $(if $(MIRROR),MIRROR="$(DEMO_MIRROR)") CARGO_PROFILE=demo $(if $(CONFIG_WAS_SUPPLIED),CONFIG="$(abspath $(CONFIG))")
demo:  ## Run a local Docker deployment of dev (DEMO_REF= picks another commit)
	@tree=$$(tools/dev/demo/worktree "$(DEMO_REF)") && echo "demo: $(DEMO_REF) at $$(git -C "$$tree" rev-parse --short HEAD) in $$tree" && \
		env -u CONFIG $(MAKE) -C "$$tree" --no-print-directory web $(DEMO_ARGS) && \
		exec env -u CONFIG $(MAKE) -C "$$tree" --no-print-directory demo-checkout $(DEMO_ARGS)

# demo-checkout runs in the demo worktree. demo builds web first, because the
# image copies web/dist and a new worktree has none.
# A passphrase-protected age identity is unlocked once, here: sops runs
# SOPS_AGE_KEY_CMD once for each recipient it tries, and this recipe decrypts
# twice, which would ask for the passphrase repeatedly. The unlocked identity is
# passed to the decrypts as SOPS_AGE_KEY and kept out of the demo run itself.
# A failed unlock drops the command too, so the demo starts without sign-in
# rather than asking again.
demo-checkout:
	@if [ "$(CONFIG_WAS_SUPPLIED)" != yes ] && [ -z "$$DEV_GITHUB_CLIENT_ID" ] \
		&& [ -z "$$SOPS_AGE_KEY" ] && [ -n "$$SOPS_AGE_KEY_CMD" ]; then \
		if identity=$$(eval "$$SOPS_AGE_KEY_CMD"); then \
			SOPS_AGE_KEY=$$identity; export SOPS_AGE_KEY; unset SOPS_AGE_KEY_CMD; \
		else echo "demo: could not unlock the age identity" >&2; unset SOPS_AGE_KEY_CMD; fi; \
	fi; \
	if [ "$(CONFIG_WAS_SUPPLIED)" = yes ]; then \
		echo "demo: using CONFIG=$(CONFIG)"; \
		exec $(MAKE) --no-print-directory demo-run CONFIG="$(CONFIG)"; \
	elif [ -z "$$DEV_GITHUB_CLIENT_ID" ] && command -v sops >/dev/null 2>&1 \
		&& sops --decrypt --extract '["DEV_GITHUB_CLIENT_ID"]' $(DEMO_KEYS) >/dev/null 2>&1; then \
		echo "demo: GitHub sign-in from $(DEMO_KEYS)"; \
		exec sops exec-env $(DEMO_KEYS) 'env -u SOPS_AGE_KEY $(MAKE) --no-print-directory demo-run CONFIG=tools/dev/demo/config-oauth.toml'; \
	elif [ -n "$$DEV_GITHUB_CLIENT_ID" ]; then \
		echo "demo: GitHub sign-in from the environment"; \
		exec $(MAKE) --no-print-directory demo-run CONFIG=tools/dev/demo/config-oauth.toml; \
	else \
		echo "demo: no sign-in (sops cannot decrypt $(DEMO_KEYS)); publishing is off"; \
		exec env -u SOPS_AGE_KEY $(MAKE) --no-print-directory demo-run CONFIG=tools/dev/demo/config.toml; \
	fi

demo-run: CONFIG := $(if $(CONFIG_WAS_SUPPLIED),$(CONFIG),tools/dev/demo/config.toml)
demo-run:
	@MIRROR="$(MIRROR)" tools/dev/demo/mirror-check
	@LIBREPAPER_APP_ORIGIN=http://localhost:$(PORT) $(MAKE) --no-print-directory site
	@CONFIG="$(CONFIG)" PORT="$(PORT)" SITE_PORT="$(SITE_PORT)" OPEN="$(OPEN)" tools/dev/demo/compose run

demo-stop:  ## Stop the demo containers and retain their named volumes
	@tools/dev/demo/compose stop

demo-wipe:  ## Stop the demo and explicitly delete its named volumes
	@tools/dev/demo/compose wipe

# The desktop app normally opens app.librepaper.org. The demo builds dev in the
# worktree under the git directory (see demo), so the app is built there too and
# opens against the demo. DEMO_REF= picks another commit. When nothing answers on
# PORT, tools/dev/demo/desktop starts the demo and stops it when the app closes.
demo-desktop:  ## Open the desktop app against the demo of dev, starting the demo when none is running
	@tree=$$(tools/dev/demo/worktree "$(DEMO_REF)") && \
		exec env -u CONFIG $(MAKE) -C "$$tree" --no-print-directory demo-desktop-checkout $(DEMO_ARGS)

demo-desktop-checkout: desktop
	@PORT="$(PORT)" CARGO_PROFILE="$(CARGO_PROFILE)" tools/dev/demo/desktop

# --- the web app -----------------------------------------------------------
#
# Svelte, Skeleton, CodeMirror and Loro, bundled into the pages the binary
# embeds. The output goes to web/dist, so nothing under that directory is
# edited by hand. The build refuses to run if a page has drifted from the
# design system -- see web/tests/unit/vocabulary.js.

web: $(SHELL_OUT)

$(SHELL_OUT): $(WEB) $(LCM)
	@command -v bun >/dev/null || { echo "bun is not installed: https://bun.sh"; exit 1; }
	@cd web && bun install --frozen-lockfile --silent && bun run build


# --- the pinned inputs -----------------------------------------------------
#
# The browser wasm renderers, the Visual glue and the loro-codemirror binding are all pinned in
# assets.lock. They are fetched, not built or vendored, and verified against that lock;
# tools/assets/pins.mjs owns fetching and moving them. Files already
# correct are left alone, so running it on every build is cheap. `pins` is the
# internal step. The files themselves depend on it order-only: a clean checkout
# resolves them as prerequisites, an already-fetched one does not re-run it.

pins:
	@node tools/assets/pins.mjs fetch

$(PINNED): | pins

# --- the docs site ----------------------------------------------------------
#
# A separate static artifact, not the shell above: docs/**/*.md rendered by
# the same markdown engine the application embeds (web/tools/build-site.mjs),
# wrapped in the sidebar from docs/nav.js, beside the landing page authored in
# web/src/site/. Built by vite.site.config.js into docs/_site, a separate
# static output that `tools/deploy/production` publishes and `make site-serve`
# previews locally.
site: pins
	@command -v bun >/dev/null || { echo "bun is not installed: https://bun.sh"; exit 1; }
	@cd web && bun install --frozen-lockfile --silent && bun run build:site

site-serve: site
	@cd web && bun run serve:site -- --port $(SITE_PORT) --strictPort
