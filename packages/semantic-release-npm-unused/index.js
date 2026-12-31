/**
 * Loading this file means `.releaserc.json` names `@semantic-release/npm`.
 * This repository publishes nothing to npm and keeps that plugin, and the npm
 * CLI it brings, out of the tree. The release writes the version with the
 * `npm version` step of `@semantic-release/exec` instead. See README.md.
 */
throw new Error(
    '@semantic-release/npm is not installed in this repository on purpose. ' +
        'See packages/semantic-release-npm-unused/README.md.',
);
