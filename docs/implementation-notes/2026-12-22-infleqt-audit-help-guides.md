# 2026-12-22 — Infleqt Audit help guides and the Help link (5b)

**Commit:** see the 5b pull request for #6247.

## Design

The guides are an "Infleqt Audit" group of the existing help site, in two
folders the manifest lists whole:

```
docs/user/how-to/audit-firm/    start-here, set up a client, invite client people,
                                send requests, review answers, stay on top of requests
docs/user/how-to/audit-client/  start-here, accept your invitation, answer a request,
                                add colleagues, choose your emails
```

They are how-tos in the existing template, with every on-screen label written
as a `{{ui:…}}` token, so a renamed label follows into the guide on the next
docs build.

The product links to them from two places, each opening a new tab:

- the account menu of the product frame, in a client workspace and in the
  organization console, when the edition is `AUDIT` (`frameHelpHref`), through
  a `helpHref` prop on `AppShell` and `TopChrome`;
- the client frame's header (`AUDIT_CLIENT_HELP_URL`).

## Files

| File | Role |
| --- | --- |
| `docs/user/how-to/audit-firm/*.md`, `docs/user/how-to/audit-client/*.md` | The guides |
| `site/users/manifest.json` | The Infleqt Audit group, its two sections and their order |
| `src/lib/edition/help-links.ts` | The two addresses and which frame shows a Help row |
| `src/components/layout/TopChrome.tsx`, `AppShell.tsx` | The `helpHref` prop and the menu row |
| `src/app/t/[tenantSlug]/(app)/layout.tsx`, `src/app/org/[orgSlug]/layout.tsx` | Pass the firm's address for an audit-edition frame |
| `src/app/t/[tenantSlug]/client/layout.tsx` | The client header's Help link |
| `messages/en.json`, `messages/bg.json` | `nav.help`, `clientArea.help` |

## Decisions

- **A section of the existing site** (owner decision 184), not a third site:
  the build, the label tokens and the publication rules are reused as they are.
  The guides sit under `how-to/`, so they need no `route:` frontmatter.
- **English first** (185). The build reads labels only from
  `messages/en.json`; teaching it Bulgarian is the follow-up's work. Until it
  ships, the Bulgarian label of the Help link says the guides are in English
  ("Помощ (на английски)"), so a Bulgarian reader is not surprised.
- **The address is the host's to pass**, not something `TopChrome` knows:
  the chrome is shared UI that names no product, and an Inflect Compliance
  frame passes nothing and shows no Help row.
- **A link that cannot rot silently.** The link is an address in the product
  and the guide is a file in `docs/user/`; nothing else ties them. A unit test
  reads the same manifest and slug rule as the docs build and fails when either
  address stops naming a published guide.
