# 2026-12-27 — The UI's texts come as a chunk, not in every page

**Issue:** #6877

## Design

The root layout gave next-intl's server provider the whole message catalogue. A
server component's props are written into the HTML for the browser, so every page
that was loaded in full carried the text of every page of the product. A page outside
a workspace and an organization is sent the few texts it reads since the same day
([its note](2026-12-27-public-page-texts.md)). This is for all the others, which may
read any text.

`src/components/i18n/MessagesProvider.tsx` is a client component. It imports the
catalogue of the reader's language itself, so webpack puts it into a chunk of its own
under `/_next/static`, and the layout hands on the language, the time zone and the
time only. The server renders with the same catalogue, so the first HTML is still in
the reader's language, and React keeps it on screen until the chunk is there. A public
page's few texts go through the same provider (`texts`), and no chunk is loaded there.

Measured on production builds, English, the module's home on one without the change and
all the others with it:

| Page | HTML | compressed |
|---|---|---|
| `/t/<slug>/pm`, before | 2,434 KB | 657 KB |
| `/t/<slug>/pm` | 140 KB | 16 KB |
| `/t/<slug>/dashboard` | 190 KB | 22 KB |
| `/t/<slug>/controls` | 226 KB | 22 KB |
| `/login`, with its own few texts | 66 KB | 21 KB |

The texts are one file of 2,079 KB, 612 KB compressed. The first page of a workspace
loads it beside the HTML instead of inside it, so that visit weighs what it did. Every
later one takes it from the browser, which keeps it for a year.

## The page names the file (added 28 December)

As first built, the browser learned of the file from the code that reads it, which
runs after every other script. React holds back a page until it has the texts, so the
page could be seen and took no tap: a tap on "New risk" right after the page appeared
did nothing, and was not repeated. Two phone suites of the end-to-end tests found it,
in the run of the pull request itself (#6887), where that check is not a required one.

`src/components/i18n/TextsScript.tsx` puts the chunk's script tag into the page's head,
so it loads beside the other scripts. Measured on a phone-sized page of `/t/<slug>/risks`,
the processor slowed four times, an empty cache, in English: from the moment the HTML was
there to the moment the texts' script had run, and what became of a tap made by a test as
soon as the button could be seen:

| | wait for the script | taps lost |
|---|---|---|
| The code that reads the texts asks for them | 2.2 to 3.0 s | 4 of 4 |
| `<link rel="preload">` in the head, which is what `next/dynamic` writes | 0.8 to 2.1 s | 0 of 4 |
| `<script async>` in the head | none | 0 of 14 |

Webpack waits for a script tag it finds in the page and does not ask for the file again,
and a tag that failed before webpack looked never answers. The page would take no tap for
the two minutes that webpack allows. So the head also takes a failed script of the app out
of the page (`src/lib/failed-scripts.ts`), and webpack asks again at once. That holds for
Next's own scripts too, which had this before.

In Bulgarian, whose file is larger, and on a page that is tapped the moment it appears,
some tenths of a second are left while the scripts run. A tap in that time is kept and
done afterwards: [its own note](2026-12-28-early-taps-are-kept.md).

The tag needs the chunk's name on the server. Next keeps that list for `next/dynamic`
in its request store, which is not public: if it is gone after an upgrade the page works
as it did without the tag, and `tests/e2e/page-weight.spec.ts` is red.

## Files

| File | Role |
|---|---|
| `src/components/i18n/MessagesProvider.tsx` | Loads the catalogue and gives it to next-intl's client provider |
| `src/components/i18n/TextsScript.tsx` | Names the chunk in the page's head |
| `src/lib/failed-scripts.ts` | Takes a script that did not arrive out of the page |
| `src/app/layout.tsx` | Mounts it around `<Providers>` |
| `tests/rendered/messages-provider.test.tsx` | The wait, the language, a chunk that did not arrive |
| `tests/guardrails/i18n-locale-infrastructure.test.ts` | The layout does not hand the catalogue on again |
| `tests/e2e/page-weight.spec.ts` | The size of the HTML, that it names the file, and that the second page takes the texts from the browser |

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
