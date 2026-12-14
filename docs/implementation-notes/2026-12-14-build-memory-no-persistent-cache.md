# 2026-12-14 — A production build writes no webpack cache

**Commit:** `<sha>` fix(build): stop writing the webpack cache nobody reads

`Build` on `main` reached 11,975 MB of its 12,288 MB `Report peak memory`
ceiling at `f0f0a45`, and a pull request adding two admin pages crossed it
twice (12,327 and 12,373 MB). This finds what grew and removes it.

## What grew

162 `Build` logs from `main`, two a day from 2026-09-17 to 2026-12-14, read for
the peak `used`, the peak `next-build` RSS and the route count in Next's route
table:

| date | routes | peak `next-build` | peak `used` |
|---|---|---|---|
| 2026-09-22 | 770 | 6.8 GB | 9.1 GB |
| 2026-10-07 | 790 | 8.4 GB | 10.7 GB |
| 2026-10-27 | 889 | 8.9 GB | 10.0 GB |
| 2026-11-24 | 929 | 9.3 GB | 10.4 GB |
| 2026-12-08 | 977 | 9.8 GB | 10.9 GB |
| 2026-12-14 | 1,117 | 10.9 GB | 12.0 GB |

From October on, the peak follows the route count, at about 8 MB per route.
The Next upgrades in that window (16.3.6 to 16.5.0) made no step of their
own.

## Where the peak is

Reproduced on a 4-core, 16 GB machine (the runner's size) with CI's Node 24,
`NODE_OPTIONS` and `NODE_ENV`, sampling RSS every 2 s, and lined up against the
spans in `.next/trace`:

| span (server compilation) | RSS during it |
|---|---|
| `make` (96 s) | up to 5.6 GB |
| `seal`, including minification (34 s) | up to 7.3 GB |
| `webpack-close` (51 s) | **up to 11.2 GB** |

`webpack-close` is where webpack writes its persistent filesystem cache. Next
configures one for every compilation with `maxMemoryGenerations: Infinity`
(`next/dist/build/webpack-config.js`) and the server's was 3.9 GB on disk
(client 0.7 GB, edge 0.1 GB). Every route adds entries to it, which is why the
peak tracked the route count.

Nothing reads that cache:

- CI has not restored `.next/cache` since the fix for #2753
  (docs/implementation-notes/2026-09-22-build-memory-cache.md), so every build
  starts cold and writes a cache that is thrown away with the runner.
- The Docker build deletes `.next/cache/webpack` on the same line it builds
  (#6178).
- The `next-build-<sha>` artifact excludes `.next/cache`.

## The change

`next.config.js` sets `cache: false` on every compilation when `options.dev` is
false. `next dev` keeps its cache.

Local measurement, same tree (`cf3e609b`), cold each time:

| | peak `used` | peak `next-build` | wall time | compile |
|---|---|---|---|---|
| cache on (run 1) | 11,937 MB | 11,231 MB | 352 s | 4.4 min |
| cache on (run 2) | 11,210 MB | 10,533 MB | 327 s | — |
| cache off | 8,595 MB | 6,753 MB | 258 s | 2.8 min |

On CI, this pull request's first run against `main`'s last run (f0f0a45),
both cold on the same runner size:

| job | `main` peak `used` | this PR | `main` `next-build` | this PR |
|---|---|---|---|---|
| `Build` | 11,975 MB | 8,766 MB | 10,903 MB | 6,394 MB |
| `E2E bundle` | 12,147 MB | 9,324 MB | 10,992 MB | 6,714 MB |

`Build`'s `next build` step went from 287 s to 171 s. `E2E bundle` had been
141 MB under its own 12,288 MB ceiling.

With the cache off, the server compilation peaks at 5.9 GB and the client at
5.8 GB. The build's peak moves to the end, when the three page-data workers
(about 0.5 GB each) run beside the parent process.

## The output is the same

`.next/static` and `.next/server` were compared file by file (4,165 files)
between both cache-on builds and the cache-off build. The same 223 files
differ in both comparisons, so they differ between any two builds:

- 218 `page_client-reference-manifest.js`, identical once their keys are
  sorted;
- `server-reference-manifest.js` and three `page.js` files, which carry the
  per-build server-action ids;
- `middleware-build-manifest.js`, which carries the build id.

## Decisions

- **Off for every production build, not only CI.** The Docker build also
  writes and then deletes the cache, and the nightly load and DAST builds are
  cold too. A local second `next build` loses its warm cache; a warm build was
  measured slower than a cold one on CI in September, and the cost of writing
  the cache is paid by every build.
- **No switch to turn it back on.** An environment variable nobody sets would
  read as a supported mode. Turning the cache back on is deleting one line,
  and it needs a measurement first; the `Report peak memory` ceiling is what
  will show the cost.
- **The ceiling goes back to 12,288 MB.** #6413 raised `Build`'s to 12,800 MB
  by owner decision while this was investigated, on the understanding that it
  returns once `main` has headroom; this change is that headroom. Whether to
  tighten it below 12,288 MB is a separate decision.
- **The Docker build keeps its `rm -rf .next/cache/webpack`.** It is a no-op now,
  and it keeps the 4 GiB out of the image if the cache is ever turned back on.
