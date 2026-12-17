# Visual editor trial builds

Visual editor trial opt-ins are a build-time setting in the Reader. Set
`VITE_VISUAL_TRIAL_FORMATS` to a comma-separated list such as `latex,typst`
when building the web app. Only those formats get a Visual mode switch. An
included format opens in Source mode until the reader switches Visual on for
that format in that Reader session. Its choice follows the format when files
are changed. Other formats remain independent. An explicitly supplied blank
value denies Visual mode for every format. If the setting is omitted, the
existing Visual mode behavior is unchanged.

The setting is compiled into the deployed web app. Changing it requires a new
build and deployment. To roll back a trial, deploy the prior app version. The
trial does not migrate or rewrite document source by itself. Edits made while
Visual is enabled are saved as the document's native source.

This opt-in is branch-only and does not imply that the feature is enabled in a
release.
