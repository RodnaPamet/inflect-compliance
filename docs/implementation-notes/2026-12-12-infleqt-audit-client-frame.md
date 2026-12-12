# 2026-12-12 — Infleqt Audit 3a: the client frame

Issue #6236, Phase 3 of `docs/infleqt-audit-roadmap.md`.

## Design

The Client's namespace already had a frame of its own from 2a
(`src/app/t/[tenantSlug]/client/layout.tsx`, beside `(app)`), holding the
workspace's name and a sign-out. 3a makes it the client's portal header:

- **The client company leads** (owner decision 57): the workspace name in
  large type, with "Audited by <firm>" under it. The firm is the workspace's
  organization; `loadClient` now reads its name beside the workspace's, and
  nothing else of the firm. A workspace with no organization names no firm:
  it cannot reach the namespace anyway (`getClientCtx` refuses a workspace
  outside the audit edition), but the frame does not assume it.
- **The language switch** (58) is the product's own `LocaleSwitcher`, so it
  writes the same `inflect_locale` cookie that the email language reads.
- **The account link** (59) opens `/account/profile`. The account pages are
  outside every workspace, and the confinement test of 2H already lists them
  as a Client's own account; their back link goes to `/tenants`, which sends
  a person with one workspace to that workspace's home, the namespace for a
  Client.
- **No navigation yet** (60): 3b adds it with the request list.

## Files

| File | Role |
| --- | --- |
| `src/app/t/[tenantSlug]/client/load.ts` | Reads the firm's name with the workspace's |
| `src/app/t/[tenantSlug]/client/layout.tsx` | The header: company, firm, language, account, sign-out |
| `messages/en.json`, `messages/bg.json` | `clientArea.auditedBy`, `clientArea.account`; the unused `clientArea.title` removed |
| `tests/rendered/client-frame.test.tsx` | What the frame shows, and that it holds no navigation or other link |

## Decisions

- **The product's name is not in the frame.** It is undecided until Phase 5
  (decision 25), and "Your audit", the 2a label above the workspace name, is
  replaced by the firm line, which says the same thing with the firm's name.
- **"Одитор: <firm>" in Bulgarian**, not a participle, so the line does not
  have to agree in gender with whatever the company's name is.
