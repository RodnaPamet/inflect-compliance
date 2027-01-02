# 2027-01-02 — What a production build spends its time on

**Commit:** `<sha>` perf(build): two steps of the build no longer take the square of the product's size

## What happened

The step that builds the product in CI took 226 to 297 seconds until 24 December,
347 on the 26th, 502 to 785 on the 28th and 623 to 990 on 1 and 2 January. The
product had grown by half in that time, not by four.

A CPU profile of `next build`, one file for each minute, on a machine with 4 cores:

| Step | Before | After |
| --- | ---: | ---: |
| Collecting each entry's client components (server compilation) | 231 s | 21 s |
| Noting which chunks a chunk holds (client compilation) | 95 s | 0.1 s |
| All three compilations | 12.2 min | 7.9 min |
| Client chunks of the route handlers | 24.5 MB | 0.4 MB |

Both runs had two lanes of tests beside them, so the absolute times are long.

## Causes

Both steps compare each page and route with everything else, and there are 2,500.

1. **`FlightClientEntryPlugin`** starts at each entry and walks every module below
   it, to find the client components, style sheets and server actions it uses. A
   route handler has next to none, and below it lies most of the server's code.
2. **Webpack's `FlagIncludedChunksPlugin`** notes in each chunk which others it
   holds whole, so that a browser does not load them again. Next makes a client
   chunk for every route handler as well, all but empty, which no browser asks for.
   Those 2,000 hold each other. Each was compared with each, the list was sorted
   anew for every one found, and each file carried the numbers of all the others,
   12 KB. So did the scripts of six layouts and a page, which browsers do load.

## Design

- **`patches/next+16.5.3.patch`**, one more file: before the walks start, one pass
  over the module graph finds what leads to no client component, style sheet or
  server action. The walks pass it by. They remember where they have been by path,
  so a path is passed by only if every module that has it leads nowhere.
- **`next.config.js`**: the chunks of route handlers are left out of what the second
  step compares. Pages, layouts and what they load later are compared as before.

What is built is the same. Both builds wrote the same files. Each of the 2,488
client manifests names the same modules and style sheets, and each of the 2,491
traces the same files. The one difference is the lists of chunk numbers that are
gone: 24 MB in the chunks of route handlers, and about 12 KB in each of the six
layouts and the page.

## Decisions

- **The second one without a patch.** Webpack is one minified file inside Next, and
  its hooks let a configuration change what a plugin is given.
- **`flagIncludedChunks` is not switched off**, which would be one line. A browser
  would then load a small chunk again that a larger one has brought.
- **A third step is left alone**: `TraceEntryPointsPlugin` notes for every file the
  files it leads to and reads it for the entries only. It takes 5 seconds.
- **The heap is another matter (#7076).** What stays alive while webpack compiles
  grows with the product and is not less by this.

## Tests

`tests/guardrails/next-build-memory.test.ts` runs the patched plugin over 40 pages
above the same 50 files, and `tests/unit/next-config-shared-chunks.test.ts` compiles
four small entries with the real configuration. Both fail without the change.
