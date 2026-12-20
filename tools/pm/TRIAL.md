# Visual editor availability

The Reader uses the V2 Visual editor for supported formats. Its availability is configured at build time with `VITE_VISUAL_TRIAL_FORMATS`, a comma-separated list such as `latex,typst`. Only included formats show the **Source / Visual** picker in the editor pane. Each format opens in Source mode until Visual is selected in that Reader session; the choice follows that format when files change. An explicitly supplied blank value disables Visual mode for every format. When the setting is omitted, the existing availability behavior applies.

The setting is compiled into the web app, so changing it requires a new build and deployment. Visual edits are saved as the document's native source. The editor does not migrate or rewrite source merely by being enabled.
