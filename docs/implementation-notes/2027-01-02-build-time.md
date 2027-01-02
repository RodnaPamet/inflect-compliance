# 2027-01-02 — What a production build spends its time and memory on

**Commit:** `<sha>` perf(build): three steps of the build no longer take the square of the product's size

## What happened

The step that builds the product in CI took 226 to 297 seconds until 24 December,
347 on the 26th, 502 to 785 on the 28th and 623 to 990 on 1 and 2 January. Its
process grew by 0.2 GB a day in the same time, and builds began to run out of
their heap (#7076). The product had grown by half, not by four.

Three whole builds on a machine with 4 cores, two of them with a CPU profile:

| | Before | Causes 1 and 2 mended | All three |
| --- | ---: | ---: | ---: |
| Collecting each entry's client components (server) | 231 s | 21 s | |
| Noting which chunks a chunk holds (client) | 95 s | 0.1 s | |
| The requests of all entries | 551 MB | 551 MB | 0.2 MB |
| Most heap in use | | 7.3 GB | 5.0 GB |
| All three compilations | 12.2 min | 7.9 min | 5.7 min |

The first two had other work beside them, so their times are longer than they need be.

And on CI, two runs of the same hour, without and with this change:

| | Before | After |
| --- | ---: | ---: |
| The `Build` job's build | 14.0 min | 6.5 min |
| The `E2E bundle` job's build | 16.4 min | 7.2 min |
| Largest size of the process in `Build` | 9.3 GB | 8.0 GB |

The process is larger than its live heap, because V8 lets garbage lie while it is
far from its limit.

## Causes

Each of these holds every page and route against all the others, and there are 2,500.

1. **`FlightClientEntryPlugin`** starts at each entry and walks every module below
   it, to find the client components, style sheets and server actions it uses. A
   route handler has next to none, and below it lies most of the server's code.
2. **Webpack's `FlagIncludedChunksPlugin`** notes in each chunk which others it
   holds whole, so that a browser does not load them again. Next makes a client
   chunk for every route handler as well, all but empty, which no browser asks for.
   Those 2,000 hold each other. Each was compared with each, the list was sorted
   anew for every one found, and each file carried the numbers of all the others,
   12 KB. So did the scripts of six layouts and a page, which browsers do load.
3. **The request of an app entry** carries the path of every page and route of the
   product, about 220 KB of text. Webpack keeps the request several times over, in
   the module's identifier, its name and its resource, for each of the 2,500, and
   compares and hashes them. The loader that gets the list asks it one thing: which
   static paths stand beside this entry's own dynamic segments.

## Design

- **`patches/next+16.5.3.patch`**, three more files. Before the walks start, one
  pass over the module graph finds what leads to no client component, style sheet or
  server action, and the walks pass it by. They remember where they have been by
  path, so a path is passed by only if every module that has it leads nowhere. And
  an entry's request names only the paths that share the way to one of its dynamic
  segments, which are the ones the loader answers from.
- **`next.config.js`**: the chunks of route handlers are left out of what the second
  step compares. Pages, layouts and what they load later are compared as before.

What is built does the same. The builds wrote the same files, style sheets among
them. Each of the 2,488 client manifests names the same modules, and each of the
2,491 traces the same files. Two things differ. The lists of chunk numbers are gone:
24 MB in the chunks of route handlers, about 12 KB in each of the six layouts and the
page, and a few hundred bytes in 29 others. And webpack makes the number of a server
module out of its request, so some of those numbers are new, as they are whenever a
route is added. (The third build here ended before its last file: the script that
measured its memory had used up its file handles. CI builds it whole.)

## Decisions

- **The second one without a patch.** Webpack is one minified file inside Next, and
  its hooks let a configuration change what a plugin is given.
- **`flagIncludedChunks` is not switched off**, which would be one line. A browser
  would then load a small chunk again that a larger one has brought.
- **Another step is left alone**: `TraceEntryPointsPlugin` notes for every file the
  files it leads to and reads it for the entries only. It takes 5 seconds.
- **The heap's limit stays where it is**, 9,216 MB, 4 GB above the most that was in
  use here. What is left grows with the product, not with its square.

## Tests

`tests/guardrails/next-build-memory.test.ts` runs the patched plugin over 40 pages
above the same 50 files, with a button, a style sheet and a server action three files
down, and Next's own entries and loader over 62 pages, one of them dynamic with a
static page beside it. `tests/unit/next-config-shared-chunks.test.ts`
compiles four small entries with the real configuration. Each fails without its
part of the change.
