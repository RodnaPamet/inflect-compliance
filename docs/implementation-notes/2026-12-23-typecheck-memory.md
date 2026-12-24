# 2026-12-23: the type check drops its types as it goes

**Script:** `scripts/typecheck.mjs`, which `npm run typecheck` and
`npm run typecheck:rendered` run in place of `tsc --noEmit`.
**Test:** `tests/unit/typecheck-drops-its-checkers.test.ts`.

## The problem

`tsc` keeps every type it makes until it ends, so its memory grows with every
file and every Prisma model. The ceiling of the root check was raised twice for
that (8192 to 12288 to 14336 MB on a 16 GB runner). Past the ceiling the job ends
with exit 134 and no type error, on whichever pull request comes next.

Measured on the finished PM module, checking the program file by file:

| Program | Files | After loading | With every type |
|---|---|---|---|
| root | 18,900 | 5.2 GB | about 14.2 GB |
| rendered suites | 13,800 | | more than its 8 GB: exit 134 |

No single file is to blame. The largest makes 139,000 of 5.4 million types; most
types are made for one file and never asked for again.

## The change

The files are read, parsed and bound once, and checked one after another. When
the checker holds as many types as the heap has room for, it is dropped with all
of them and the next file gets a new one, which `ts.createProgram` gives over the
same parsed files (`oldProgram`, as the compiler's own watch mode does). The
script works the number out from the heap it is given and what loading took.

Measured on the finished module, each time without a type error:

| Program | Ceiling | Checkers | Time here | Most memory in use |
|---|---|---|---|---|
| root | 14 GB | 4 | 11 min | 13.0 GB, much of it waiting to be collected |
| root | 9 GB | 9 | 11 min | 9.1 GB |
| rendered suites | 8 GB | 5 | 6 min | 7.2 GB |

What is checked is the same: the same config, every file of the program once, the
compiler's own diagnostics in the compiler's order (config and syntax, then
options and globals, then the files). The test runs the script beside `tsc` on
small projects with errors of each kind, once with one checker and once with a
new checker for every file, and compares the reports.

## What to know

- A type that many files share is made again by each checker: one checker makes 5.4
  million types, four make 6.9 and nine 8.4. Four and nine took the same time here,
  so a lower ceiling costs little. The root check keeps its 14336 MB.
- No build record is written. For repeated runs on one's own machine
  `npx tsc --noEmit` still keeps one (`incremental`), and still needs the memory.
- `npm run typecheck:ui-boundary` stays plain `tsc`: it is small.
- If a ceiling is met again, the loaded files have outgrown it. The generated
  Prisma client is the largest of them.
