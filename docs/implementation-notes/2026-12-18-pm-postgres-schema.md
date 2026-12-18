# 2026-12-18 — The PM module's Postgres schema (P6)

**Commit:** pull request P6 of `docs/inflect-business/islestone-module.md`

## Design

Owner decision 808 puts the Islestone module's tables in a Postgres schema of
their own, `pm`, through Prisma's multi-schema support:

- the datasource names `["public", "pm"]`;
- all 581 existing declarations say `@@schema("public")`, added by a script
  and `prisma format`;
- an empty `pm` schema is created with `USAGE` for `app_user`.

The database does not otherwise change. Prisma 7.10 needs no preview feature,
and the fresh-database drift check compares the same 101 statements as before.

## Files

| File | Role |
|---|---|
| `prisma/schema/*.prisma` | `schemas` on the datasource; `@@schema("public")` on every model and enum |
| `prisma/migrations/20261218140000_pm_schema` | `CREATE SCHEMA "pm"`, `GRANT USAGE` |
| `tests/guardrails/rls-coverage.test.ts` | Policies and FORCE read over both schemas |
| `tests/helpers/db.ts` | The reset finds tables in both schemas and qualifies each |
| `tests/guards/pm-schema-qualified-sql.test.ts` | PM SQL qualifies `pm` names; nothing sets `search_path`; each declaration is in its file's schema |

## Decisions

- **One mechanical pull request.** Every schema file is touched once, so the
  change lands alone and is rebased by rerunning the script rather than
  resolving conflicts by hand.
- **The purge waits for P8.** It deletes by bare table name from `public`'s
  catalogue. Widening it is P8's work with the other Platform hooks. Until
  then no `pm` table exists for it to miss.
- **The guard reads names from the schema, not from a list.** Until the
  module's first model it finds no `pm` name. Its planted cases prove that
  each rule fails.
