# 2026-12-28 — What is tapped before the page is ready is done when it is

**Issue:** #6877 (found in the end-to-end tests of #6887)

## Design

The server's HTML is on the screen before the scripts have run. Until React has taken
the page over a tap does nothing: before React listens nobody hears it, and after that
React lets go of a tap it cannot answer yet. The same goes for text typed into a field.

While every page carried the UI's texts, its HTML ended so late that React was there
when it did. Since the texts are a file (#6877) the HTML is a twentieth of that and
the page can be seen much sooner than it can be used.
[Naming the file in the page](2026-12-27-texts-in-a-chunk-of-their-own.md) takes away
the seconds it was asked for too late. What is left is the time the scripts take to run,
which depends on the phone. On a build with the file named, a Bulgarian page was tapped
eleven times, at once and up to 1.6 seconds after it could be seen, and all eleven taps
were lost: React had the texts 0.2 to 0.6 seconds after it began to listen, and up to 1.2
seconds with the processor slowed four times.

So the page keeps what it cannot do yet (`src/lib/early-input.ts`):

1. An inline script in the head (`KEEP_EARLY_INPUT`) keeps the last tap on something
   that takes one by a script alone, and the text of each field. React does not hear of
   either.
2. When the page is React's, `<Providers>` calls `playEarlyInput()` in its first effect,
   which comes after every other. It types the texts again and repeats the tap from
   `pointerdown` to `click`.
3. React takes the parts of a page over one after the other (each `<Suspense>`), and stops
   an event for a part that it does not have yet. From then on that is what is kept, also
   when it was played back a moment ago, and it is played a tenth of a second later.

## Files

| File | Role |
|---|---|
| `src/lib/early-input.ts` | The script, and what plays it back |
| `src/app/layout.tsx` | Puts the script into the head, with the page's nonce |
| `src/app/providers.tsx` | Plays it back once |
| `tests/rendered/early-input.test.tsx` | Both, against the real React: a page that waits for its texts, a part that comes later, a part that is drawn anew |
| `tests/e2e/early-input.spec.ts` | Both, in a browser that gets the page's scripts only after the tap |

## Decisions

- **The last tap only.** Somebody who taps twice because nothing happened means one
  tap, and somebody who taps another button has changed their mind.
- **Never what the browser does by itself**: links, the button that submits a form,
  checkboxes and lists. They worked before, and a second time would undo the first.
- **React is not asked before it can answer.** An event for a page that it does not have
  yet makes React try to take it over there and then. When the texts are missing that
  fails, and React then often threw the server's HTML of the main part away and drew it
  anew, seconds later, without the tapped button: on 4 of 12 pages that were tapped
  early, on none of 16 that were not, and on none of 12 once React no longer heard of it.
- **From then on React says itself what it has done.** It stops an event that it cannot
  answer and lets every other through. A tap that came through is done and is not
  repeated. An earlier version guessed this from the order of timers. On a slowed phone
  the timer came late, and taps were thrown away.
- **The button in the same place.** If React has drawn a part anew all the same, the one
  in the same place is tapped if it is of the same kind and says the same. It is waited
  for, at most ten seconds.
- **All of a tap, not only its click.** Menus open on the pointer, dialogs on the click.
- **No limit of time.** A tap is kept as long as the page is open: it is what the person
  asked for last.
