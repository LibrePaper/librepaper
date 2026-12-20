# Stages 26–32 workspace changes

This record covers the changes from the Stage 25 qualification record at `ab5971830` through `f9f6d0a68`. The original comparison point is `8b6897832`, where the workspace plan named Neovim as the third shared editing client alongside Source and Visual.

| Area | Changes in Stages 26–32 |
| --- | --- |
| Insert and bibliography | Source and Visual share setup validation. Insert consumes the captured target when writing begins. Bibliography import uses one readiness decision before entering the existing write paths. Mounted Insert coverage exercises replacement of a file at the captured path. |
| Search | Replace All preflights the full batch before writing. Search captures Loro container identity before editor preparation and validates live source before each write. The editor adapters propagate whether a failed replacement already committed text. Reader distinguishes a refusal before any write from a partial replacement. |
| Review | Review resolves Loro cursors against the current text container and refuses decisions whose range no longer resolves. A shared Rust and JavaScript fixture checks bulk rejection and exact UTF-16 comment recovery. The history deployment case requires both clients to see the same ordered discussion around restoration. |
| Directory and comparison | The unchecked test-only rename API was removed. Rename fixtures and the mutation campaign now exercise checked relocation. History comparison activity derives from the saved view instead of a separate active flag. |
| Rendering | Candidate preview builds one tree and captures revision and provenance before awaiting assets. Normal preview and explicit Run share figure preparation where their route rules agree. Candidate preview still requires the captured assets and verifies the candidate revision before rendering. |
| Language support | The outline, LaTeX tokenizer and folding, and live Visual parser share the standard LaTeX section hierarchy. Visual retains its own editable levels and class-specific front-block commands. Markdown link and citation completion share code-context detection. |
| Retirements and coverage | The unused Visual numbering and label scanners and the legacy LaTeX, Org, and Typst tokenizers were removed. The live ProseMirror parser and projection exercise the legacy corpus. Task goldens remain for the task scanner. The mounted editor fixture uses the shared Chromium driver. |

## Change from the original workspace baseline

Relative to `8b6897832`, `web/src` is down 15,635 net lines. `Editor.svelte` is up 298 lines and `Reader.svelte` is down 497 lines. The source total includes retired implementations. Editor still coordinates the native surfaces, their commands and handoff. Reader still composes opening, project services and browser presentation. The shared editing core provides document sessions, guarded plans and history for Source, Visual and the Neovim bridge. [Editing contract](editing.md) · [Reader ownership](reader-ownership.md)

## Current limits

- Source can dispatch its active-file snippet through CodeMirror and write auxiliary edits separately. Search applies preflighted replacements one file at a time. A partial result preserves writes that already committed. An undo group groups edits and provides no multi-file rollback guarantee.
- The shared LaTeX hierarchy describes standard command order. Editable syntax, arguments, source ranges and projection remain format-specific. Live corpus coverage exercises parser and projection behavior. Visual appearance still needs mounted-browser evidence.
- Preview, explicit Compile Now, Run, export and agent requests retain separate publication and execution rules. Shared figure preparation leaves the renderer routes, worker ordering and consent boundaries in their existing owners.
- The [release matrix](compatibility.md) and [rollback requirements](work-order.md) still govern qualification. Source line counts do not measure browser behavior, durable replay, or migration compatibility.
