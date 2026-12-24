# 2026-12-24: the lint reads types from the source alone

**Config:** `tsconfig.lint.json`, named by the typed block of `eslint.config.mjs`.
**Guard:** `tests/guards/no-floating-promises.test.ts`.

## The problem

`@typescript-eslint/no-floating-promises` needs types, so every file under `src/`
is linted with a TypeScript program. The project service gave it the program of
`tsconfig.json`, which also holds the tests, 5,500 files that no typed rule asks
about. On the finished project management module, `npm run lint` then ran out of
the 8 GB that CI gives it, after 12 minutes, with exit 134 and nothing said about
the code. It was measured before a pull request met it.

| Finished module | Files the program starts from | Loaded | `eslint .` with an 8 GB heap |
|---|---|---|---|
| `tsconfig.json` | 11,900 | 5.4 GB | exit 134 |
| `tsconfig.lint.json` | 6,100 | 3.7 GB | passes |

## What to know

- A linted file that is in no program is an error that names the file, so a typed
  rule for files outside `src/` needs them in `tsconfig.lint.json`.
- `**` in a TypeScript config does not enter a directory whose name begins with a
  dot. The six routes under `.well-known` were in the old program only because
  tests import them; the config names them itself now.
- A test that lints a planted path turns the typed parse off with `project: null`.
- Most of what is loaded is the generated Prisma client, 133 MB of declarations. If
  the lint meets its ceiling again, look there first. The type check met the same
  growth another way (2026-12-23-typecheck-memory.md).
