# 2026-12-31 — A search finds the text as it was typed

**Commit:** `(this PR)` fix(search): find `%`, `_` and `\` as they are typed, everywhere (#6918)

## Design

Prisma sends `contains`, `startsWith` and `endsWith` as `LIKE` / `ILIKE` and a
case-insensitive `equals` or `not` as `ILIKE`, with the value as it is. So `100%`
also found "1000 done", `srv_a` found "srvXa", and a text ending in `\` was an
invalid pattern. Measured on this version (7.10):

| Written | Sent |
|---|---|
| `contains` / `startsWith` / `endsWith` | `LIKE ('%' \|\| $1 \|\| '%')`, `ILIKE` when insensitive |
| `equals` / `not`, insensitive | `ILIKE $1` / `NOT ILIKE $1` |
| `in` / `notIn`, insensitive | `LOWER(col) IN (LOWER($1), …)` |

`src/lib/db/like-text.ts` holds `escapeLike` and, for raw SQL, `containsPattern`.
Every condition that is not a constant of the code uses it: 118 of them. Four
files had a copy of their own, and now use this one.

`local/like-text-is-escaped` refuses the next one that does not.

## Decisions

- **A lint rule, not a list of conditions that take a person's text.** Whether a
  value is a person's text is a judgement somebody has to make again at each new
  condition. "Is it a constant of this code" can be read from the file. So a
  prefix built from an id is escaped too, which costs nothing.
- **`in` is left alone, on purpose.** It is not a pattern, so an escaped value
  there would match nothing. The rule never asks for one.
- **Nobody was taken for somebody else.** Three conditions find a person
  this way, by address or account id (the sponsor of an agent identity, the sender of a Teams
  message, one's own employment record). Each compared the exact key again
  afterwards, so the pattern only made the first read wider. What was wrong was
  the answer of a search, and "this name is taken" for a name that was free.
- **No setting of Prisma does this.** An extension that rewrote every `where`
  would also rewrite the constants that are meant as they stand, and would hide
  from the reader of a query what is sent.
