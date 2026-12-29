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

## 29 December: the rendered suites met their ceiling

`typecheck:rendered` ended without a type error at 8.1 of its 8.2 GB, on `main` and
on PR 6935, whose program was 5 files larger than one that had passed. Its ceiling
is 10240 MB since (#6934). Measured under the old one, after a collection each time:

- The 16,263 files take **6.4 GB** once they are read and bound. The script had
  measured before the first checker bound them, and so counted 1.9 GB of room too
  much: 874,000 types for each checker instead of 408,000.
- **The last checker could outlive its end.** After three of five drops it was still
  in memory (770 MB) when the next program had been made. Each checker has a function
  of its own now, and after each of them the heap is back at 6.4 GB.

The check says what loading took and what the ceiling is, in its first line.

## 29 December: the Prisma client is read without its copies

Of the 219 MB of `node_modules/.prisma/client/index.d.ts`, 155 were copies (#6936). For
every relation Prisma writes four input types of the model at its other end, each the
whole type less that relation: `TenantCreateWithoutRisksInput` is `TenantCreateInput`
without `risks`. `Tenant` has a relation to nearly every one of the 715 models, so a new
model adds four such copies and a line to each of the others.

`scripts/prisma-types.mjs` says each copy as what it is, `Omit<TenantCreateInput,
'risks'>`, only where the lines are exactly the other type's less whole fields; on this
client that is all 12,604 of them. `scripts/typecheck.mjs` hands that to the compiler in
place of the file's text, and nothing in `node_modules` changes. A client that a later
Prisma writes otherwise is read as it is, and takes the room again.

| Rendered suites | Before | After |
|---|---|---|
| Its text, a character a byte | 210 MB | 63 MB |
| The client read, parsed and bound | 3.5 GB | 1.4 GB |
| All files loaded | 6.4 GB | 4.4 GB |

The first line of the check says how many copies it found. Plain `tsc`, an editor and
`next build` still read the file as it was written.

## What to know

- A type that many files share is made again by each checker: one checker makes 5.4
  million types, four make 6.9 and nine 8.4. Four and nine took the same time here,
  so a lower ceiling costs little. The root check keeps its 14336 MB.
- No build record is written. For repeated runs on one's own machine
  `npx tsc --noEmit` still keeps one (`incremental`), and still needs the memory.
- `npm run typecheck:ui-boundary` stays plain `tsc`: it is small.
- If a ceiling is met again, the loaded files have outgrown it. A checker is never
  given less than 250,000 types, so a check can end this way again once loading
  leaves less than about 1 GB of its ceiling. The first two lines of the check say
  what loading took, and whether the Prisma client's copies were found.
