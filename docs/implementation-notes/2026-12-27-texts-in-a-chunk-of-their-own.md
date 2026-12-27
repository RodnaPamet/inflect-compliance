# 2026-12-27 — The UI's texts come as a chunk, not in every page

**Issue:** #6877

## Design

The root layout gave next-intl's server provider the whole message catalogue. A
server component's props are written into the HTML for the browser, so every page
that was loaded in full carried the text of every page of the product. A page outside
a workspace and an organization is sent the few texts it reads since the same day
([its note](2026-12-27-public-page-texts.md)). This is for all the others, which may
read any text.

`src/components/layout/MessagesProvider.tsx` is a client component. It imports the
catalogue of the reader's language itself, so webpack puts it into a chunk of its own
under `/_next/static`, and the layout hands on the language, the time zone and the
time only. The server renders with the same catalogue, so the first HTML is still in
the reader's language, and React keeps it on screen until the chunk is there. A public
page's few texts go through the same provider (`texts`), and no chunk is loaded there.

Measured on a production build, English:

| Page | HTML before | after | compressed before | after |
|---|---|---|---|---|
| `/login` | 2,307 KB | 17 KB | 645 KB | 6 KB |
| `/` for somebody signed in (a redirect) | 2,299 KB | 9 KB | 643 KB | 4 KB |
| `/t/<slug>/pm` | 2,434 KB | 141 KB | 657 KB | 17 KB |

In a browser at 9 Mbit/s with 100 ms of latency, the sign-in page took 2.0 seconds to
be usable on the first visit (1.9 before) and 0.5 seconds on the second (1.2 before),
with 14 KB instead of 638 KB sent.

## Files

| File | Role |
|---|---|
| `src/components/layout/MessagesProvider.tsx` | Loads the catalogue and gives it to next-intl's client provider |
| `src/app/layout.tsx` | Mounts it around `<Providers>` |
| `tests/rendered/messages-provider.test.tsx` | The wait, the language, a chunk that did not arrive |
| `tests/guardrails/i18n-locale-infrastructure.test.ts` | The layout does not hand the catalogue on again |
| `tests/e2e/page-weight.spec.ts` | The size of the HTML, and that the second page takes the texts from the browser |

## Decisions

- **One file for each language, not one for each area.** Splitting the catalogue by
  area (the modules are 43% of it) would make the first visit after a release lighter.
  It needs each page to name the texts it uses, and a text that is left out only shows
  as a wrong word on one page. The larger part of the weight, on every visit after the
  first, is gone without that.
- **A failed chunk is asked for again.** The promise of a language is kept, because
  `use` needs the same one on every render, but not once it has failed.
- **Pages with a provider of their own** (the shared audit pack, the booking page, the
  public forms) name the few texts they need and are unchanged.
