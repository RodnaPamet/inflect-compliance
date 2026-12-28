# 2026-12-27 — Prisma's argument table stays packed

## What happened

On 27 December production stopped answering and was restarted, several times in
one morning. Before each restart answers became slow, then stopped, `/api/livez`
included, which does no work: the process itself was busy, not a dependency. The
`containers` check of `VM check` then showed the worker and the A2A listener 26
and 20 seconds old, with no new image to explain it.

## Cause

Since version 7, Prisma describes every argument of every query in one packed
table (`parameterizationSchema.graph`), so that it can reuse a query's plan for
other values. The packed table of this schema is 10 MB. The published runtime
unpacks it when a client is constructed, one object for each edge: 1,598,089 of
them, about 400 MB, per `PrismaClient`. The schema went from 431 models on
20 December to 656 on the 27th, and the edges grow with every relation.

Measured on 3.639.0, run locally with production's heap limits:

| Program | Heap limit | As published | Packed |
| --- | ---: | --- | --- |
| `dist/worker.mjs` | 576 MiB | heap out of memory after 6.5 s | runs, 180 MiB live |
| `dist/a2a-grpc.mjs` | 288 MiB | heap out of memory after 6 s | runs, 167 MiB live |
| `next start` | 768 MiB | heap out of memory, once on the first request | runs, 480 MiB live |

For the app: all 230 workspace pages without a parameter, opened three times by a
signed-in administrator. Close to its limit the collector runs all the time and
blocks the one JavaScript thread, which is why the app is slow before it dies. The
process ends itself at the heap limit, so no OOM-kill counter shows it.

## Design

`patches/@prisma+client+7.10.1.patch` changes two places of `runtime/client.js`:

- unpacking the input nodes keeps only where each node starts (a `Uint32Array`),
- looking an edge up reads it from the packed bytes, comparing keys.

Every edge was read both ways and compared: 1,598,089 edges of 58,000 nodes, no
difference. A lookup takes about 3 microseconds, constructing a client 70 ms.

## Decisions

- **A patch and not a newer Prisma.** 7.10.1 is the latest release.
- **`runtime/client.js` only.** It is the file Node loads, in the app, in the
  worker's bundles and in Jest. `client.mjs` and the edge runtime are not loaded.
- **Not one shared client.** `/api/health` and `/api/readyz` keep their own, so
  that a probe does not wait behind the app's queries. Packed, a client is cheap.
- **`tests/guardrails/prisma-client-memory.test.ts` constructs two clients in a
  192 MiB heap.** As published even one does not fit; packed, two take 97.
- **The app still gets more memory: 2,048 MiB, a heap of 1,280.** Packed, it
  peaked at 1,340 MiB resident after opening every page with that heap, which is
  more than the 1,024 MiB container of C1b. 1.5 times is 2,010, rounded up.
