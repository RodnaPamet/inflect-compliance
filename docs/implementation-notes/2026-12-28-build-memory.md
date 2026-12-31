# 2026-12-28 — What a production build keeps in memory

## What happened

Two of seven builds of a nightly security scan went wrong on the code that waits
to be merged: one ran out of heap, one took so long that its job hit the limit.
Every job here builds the product with `--max-old-space-size=8192`, and the
image that goes to production is built the same way.

`next build` compiles three times in one process, the server, the edge and the
client (`webpackBuildWorker: false`, on purpose: two processes need more memory
together). With `--trace-gc` on a GitHub runner, what is alive after a full
collection:

| Tree | Server, most | Client, first | Client, most |
| --- | ---: | ---: | ---: |
| `main` at 98eb476f8a | 7,268 MB | 5,735 MB | 6,522 MB |
| the waiting parts, as they were | 7,984 MB | 6,307 MB | 7,073 MB |
| the same, with this change | 6,010 MB | 1,780 MB | 2,407 MB |

Close to the limit the collector runs all the time, which is why such a build is
slow before it fails.

## Causes

A sampling heap profiler and a snapshot of a small app named three places in Next
16.5.0:

1. **The finished server compilation.** `runCompiler` hands out webpack's `Stats`
   with its result, and `ProfilingPlugin` keeps the compiler. Both live on in what
   the build keeps for its end, so the client is compiled beside 5 GB of modules
   that nobody reads again.
2. **The path of each traced file.** `TraceEntryPointsPlugin` joins the project's
   folder and the file's path for every page that uses the file: the same few
   thousand paths, for every page. `path.join` returns a chain of some twenty
   pieces, about 700 bytes each.
3. **The unminified code of every chunk.** The minifier reads out all chunks at
   once and leaves it to Node.js to run four at a time. What waits, and what is
   finished, stays until the last one is done.

## Design

`patches/next+16.5.0.patch`, applied by `patch-package`:

- the result carries no `Stats`, and the plugin does not keep the compiler;
- one path and one note for each traced file, shared by the pages;
- sixteen chunks are read out at a time, and a minified one lets its source go.

What two of them save, measured by taking one out again: without the shared paths
the server's most is 6,918 MB, without the limit of sixteen 7,128 MB. The first
one is what the client's column shows.

## Decisions

- **A patch, not a higher limit.** A runner has 16 GB, and the heap is not all a
  build needs: the native compiler and the minifier hold memory of their own.
- **Not `serverMinification: false`**, though it alone would save 1.1 GB: the
  image would hold the server's code unminified, and every container would load it.
- **Next's long requests stay.** Next asks for a page's client components with a
  request that spells all of them out. Asking by a digest instead was tried and
  measured, and made no difference.
- **`tests/guardrails/next-build-memory.test.ts` runs Next's own code** on
  something small, once for each of the three. All three tests fail on the published
  Next. An update of Next stops at `npm ci` when the patch no longer fits; the
  tests then say which of the three the new version still needs.
