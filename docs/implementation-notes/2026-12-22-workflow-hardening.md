# 2026-12-22 — What a workflow job may hold while it runs package code

**Commit:** `fix(security): keep write tokens away from package code in workflows`

## Design

A job that runs `npm ci`, `npx`, `pip install` or a container of somebody
else's code runs that code with everything the job can reach: its token, the
token `actions/checkout` leaves in `.git/config`, and any secret a step names.
So the rule is about the job, not about the package:

```
package job   contents: read, persist-credentials: false
              runs the packages, writes its result to an artifact
      ↓ artifact (data only)
write job     the write permission or the App token
              installs nothing, runs only repository scripts and `gh`
```

`override-freshness.yml` (`freshness` / `update` / `propose`) is the worked
example. `update` resolves with `--package-lock-only --ignore-scripts`, so no
package is unpacked, and hands over `package-lock.json`; `propose` checks the
file, mints the token and opens the pull request. The evaluation nightlies
(garak, RAG, parse fidelity) hand a report to a separate `issue` job.

A version proposed by that workflow has been public for at least seven days.
The registry's own `time` metadata decides it, and it is asked twice: once
while npm resolves (`--before`), and once over every version the finished
lockfile has and the committed one does not. A version whose age cannot be read
is refused.

## Files

| File | Role |
| --- | --- |
| `.github/workflows/override-freshness.yml` | Three jobs; only the last can write |
| `scripts/lib/release-age.js`, `scripts/check-lockfile-release-age.mjs` | The seven-day rule, over registry metadata |
| `tests/helpers/workflows.ts` | Workflows and composite actions, parsed as YAML |
| `tests/guards/workflow-package-code-holds-no-write-token.test.ts` | The job rule |
| `tests/guards/third-party-actions-are-pinned-to-a-commit.test.ts` | Every action outside `actions/*` and `github/*` names a commit |
| `tests/guards/workflow-scripts-interpolate-no-free-text.test.ts` | Free text reaches a script through `env:` |
| `tests/guards/workflow-run-jobs-ignore-fork-runs.test.ts` | A `workflow_run` job acts only on this repository's own runs |
| `src/lib/security/encryption-constants.ts` | `isPlaceholderEncryptionKey` |

## Decisions

- **Three jobs keep both**, each named in the guard with its reason:
  semantic-release publishes with the token it runs under, and the two ZAP
  scans upload SARIF and open their own issue. The guard fails on a fourth.
- **`actions/*` and `github/*` stay on tags.** They are GitHub's own, and the
  runner already trusts GitHub. Everything else names a commit with the version
  in a comment, which Dependabot reads and moves.
- **No exception for an advisory.** A fix published today waits seven days in
  this workflow. A person can still raise the pull request by hand, which is
  what an urgent fix should take anyway.
- **A tool run by `npx` is fixed by a version and a date.** `npx tool@1.2.3`
  fixes the tool and not what it depends on; `--before` fixes both. Adding
  `license-checker` to the lockfile instead would have brought about forty old
  packages into every install.
- **The placeholder rule covers the primary key only.** A deployment that
  started on a template's value has to name that value as
  `DATA_ENCRYPTION_KEY_PREVIOUS` to rotate off it, so refusing it there would
  leave no way out.
- **The placeholder match is by shape, not by length or entropy.** Each form
  starts the value and contains `_` or `-` inside fixed words, which neither
  base64 nor hex output of `openssl rand` can produce.
