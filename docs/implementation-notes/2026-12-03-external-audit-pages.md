# 2026-12-03 — the External auditor's pages (auditor step 14b, #6043)

## Design

Step 14a gave the `EXTERNAL_AUDITOR` role a read API. This step puts pages on it, in the namespace's own frame beside `(app)`:

```
/t/:slug/external-audit                 layout: workspace, sign-out, banner, nav
  page.tsx                              home: the opened areas, or "nothing shared"
  [area]/page.tsx                       read-only list + side sheet
  [area]/[id]/page.tsx                  audit packs only: the share page's view
```

- `load.ts` reads `getExternalAuditCtx` and the grant overview once per request (`react` `cache`). A refusal is a 404; a redirect (the workspace's MFA challenge) passes through `unstable_rethrow`.
- `getExternalAuditOverview` is the one new read. It describes the caller's own grant from the live authority on `ctx`:
  - the areas it opens, with their download flag;
  - the expiry;
  - the cycle names in `CYCLES` mode;
  - the granter's display name.

  It asks no area assert because it reads no register. The confinement test names it as the one exception, and pins the four models it may touch.
- The area list runs on `EntityListPage` over the area's GET route. It uses the cursor for load-on-scroll and the search box for `q`, debounced. Selection is off, so a click opens the row.
- The row's sheet reads `[area]/[id]` and lays out the fields the projection returned (`components/external-audit/area-views.tsx`). An evidence FILE offers its download only when the grant allows it.
- The pack page renders `SharedPackView`, the share client's rendering extracted unchanged. The share client keeps its token fetch and its return channel.

## Files

| File | Role |
| --- | --- |
| `src/app-layer/usecases/external-audit-reads.ts` | `getExternalAuditOverview` |
| `src/app/t/[tenantSlug]/external-audit/{layout,page,load,ExternalAuditNav}.tsx` | the frame, home, loader, nav |
| `src/app/t/[tenantSlug]/external-audit/[area]/page.tsx`, `[area]/[id]/page.tsx` | area list; pack view |
| `src/components/external-audit/{ExternalAuditAreaClient,area-views}.tsx` | list + sheet; columns and fields per area |
| `src/components/audits/SharedPackView.tsx` | extracted from `SharedPackClient.tsx` |
| `messages/{en,bg}.json` | `externalAudit.*` |

## Decisions

- **The granter is named, and nobody else.** The owner's decision of 2026-12-02 is that register rows name nobody. The issue asks the banner to say who granted access, so the overview reads one `User.name` and never an address or an id.
- **The pack page is `[area]/[id]`.** A static `audit-packs` folder would shadow `[area]` for the list. Only `AUDIT_PACKS` has a record page; every other area's record lives in its sheet.
- **Stored codes are humanised, not translated one by one.** The namespace shows another workspace's registers read-only, and an unknown code still reads as words.
- **The share page's two headings became one per file.** `SharedPackView` holds the pack's heading and the client keeps its access-denied one, so the single-H1 exemption for the share client was removed.
- **The fetches depend on the URL and the search alone.** The translator is read through a ref. A fetch keyed on it re-ran whenever its identity changed.
