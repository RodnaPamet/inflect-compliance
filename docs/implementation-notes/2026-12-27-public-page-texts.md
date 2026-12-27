# 2026-12-27: Public pages are sent only their own texts

**Commit:** `fix(i18n): public pages are sent only their own texts`

## Design

The root layout gave `NextIntlClientProvider` the whole catalogue, and React
writes a client component's props into the page. So every page load carried all
of the product's texts: about 2.5 MB in English and 3.9 MB in Bulgarian, before
compression. The sign-in page was 2.2 MB.

A page outside `/t` and `/org` now gets the parts named in
`PUBLIC_PAGE_MESSAGE_PATHS`. The root layout reads the path the middleware
stamps on the request; a path it does not know gets everything. Measured
locally, the sign-in page is 69 KB in English and 96 KB in Bulgarian.

```
request ─ middleware stamps the path ─ root layout
   /t/**, /org/**, unknown  → every text
   anything else            → PUBLIC_PAGE_MESSAGE_PATHS
```

The root layout is not rendered again on a navigation inside the browser.
Somebody who accepts an invitation goes from a small page into the app that way,
with the small page's texts. `RequireFullCatalogue`, in the layouts of `/t` and
`/org`, sees that, shows nothing and loads the page again.

## Files

| File | Role |
| --- | --- |
| `src/lib/i18n/page-catalogue.ts` | The list, and which paths get everything |
| `src/lib/i18n/pick-messages.ts` | Picks parts of a catalogue; `workspaceMessages` uses it too |
| `src/components/i18n/full-catalogue.tsx` | The scope the root sets, and the reload |
| `src/app/layout.tsx`, `src/app/t/layout.tsx`, `src/app/org/layout.tsx` | Wiring |
| `tests/unit/public-page-catalogue.test.ts` | Walks every public page's imports and fails on a namespace that is missing |

## Decisions

- **The list is written down, and a test holds it.** A list derived at build
  time would need a build step; a missing namespace shows keys to people who
  have not signed in, so it fails CI instead.
- **One list for all public pages**, not one per page. Together they are about
  60 KB, so a list per page would save little.
- **No second provider inside `/t`.** It would send the 2.5 MB again on each
  change of workspace and with each prefetched link to one.
- **The app's own pages still get everything.** Cutting those down needs a list
  per page, or the catalogue as a cached file of its own. That is separate work.
