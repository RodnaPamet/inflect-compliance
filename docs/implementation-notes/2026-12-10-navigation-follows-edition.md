# 2026-12-10 — Navigation follows the product edition (Infleqt Audit 0c)

## Design

0b made the server refuse what an audit-edition workspace may not reach. This
step makes every surface that OFFERS a destination agree with it, so nobody is
shown a link that will be refused.

| Surface | Where it is filtered |
| --- | --- |
| Side menu | `useNavSections`, in the browser, from the edition on the tenant context |
| Command palette | `usePaletteCommands`, in the browser |
| Admin hub | the server component, from the database |
| Search results | `getUnifiedSearch`, on the server |
| Notification list | `listMyNotifications`, on the server |

All five ask the one allowlist, `src/lib/edition/edition.ts`.

## Files

| File | Role |
| --- | --- |
| `src/lib/edition/use-edition.ts` | The client hook: the edition, and a predicate over hrefs |
| `src/lib/tenant-context-provider.tsx`, `src/lib/server/tenant-context.server.ts`, the tenant layout | Carry the edition to the browser |
| `src/components/layout/SidebarNav.tsx`, `src/components/command-palette/use-palette-commands.ts` | The two client surfaces |
| `src/app/t/[tenantSlug]/(app)/admin/page.tsx`, `src/app-layer/usecases/search.ts`, `src/app-layer/usecases/notification.ts` | The three server surfaces |

## Decisions

- **Navigation is never the gate.** A filtered menu protects nothing; the
  refusals are 0b's. These filters exist so the product does not offer what it
  will refuse.
- **The edition on the tenant context is optional, and absent reads as the
  whole product.** Hundreds of tests build a context value, and an ordinary
  workspace needs no field. The command palette also mounts outside a workspace,
  so the hook reads the context without requiring one.
- **The hook lives beside the allowlist, off the context provider.** Every
  tenant page loads the provider; only the surfaces that filter load the lists.
- **A section or admin group left empty is not drawn.**
- **A notification is hidden only when its link is a workspace page the edition
  does not list.** One with no link, or a link elsewhere, stays. The rows are
  kept; a move back to the whole product shows them again.
- **Search filters hits after the queries, by their href.** The per-type counts
  are computed from what is kept, so a hidden kind is not counted either.
