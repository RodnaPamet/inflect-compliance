# `@semantic-release/npm`, left out on purpose

`semantic-release` depends on `@semantic-release/npm`, and that plugin depends on
the whole npm CLI. npm ships its own dependencies packed inside its tarball, so
an advisory against one of them (`tar`, `glob`, `minimatch`, …) cannot be fixed
from here: `overrides` cannot reach a packed copy, and the fix waits for an npm
release that carries it.

Nothing here needs the plugin. This repository publishes nothing to npm, and the
one thing the plugin did, writing the new version into `package.json` and
`package-lock.json`, is one `npm version` command, which the release runs through
`@semantic-release/exec` (`.releaserc.json`) with the npm that comes with Node.

So this workspace carries the plugin's name and nothing else. npm resolves
`semantic-release`'s dependency to it, and neither the plugin nor the npm CLI is
installed. `semantic-release` loads a plugin only when `.releaserc.json` names
it, and `index.js` throws with an explanation if somebody does.

The version is a placeholder inside the range `semantic-release` 25 asks for
(`^13.1.1`). When `semantic-release` moves to a major that asks for another
range, move this version with it: outside the range, npm installs the registry's
copy again, and `tests/guards/release-tools-install-no-npm-cli.test.ts` fails.
