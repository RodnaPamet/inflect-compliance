# 2026-12-23: a patch so that `prisma generate` visits each type once

**Patch:** `patches/prisma+7.10.1.patch` (two lines of `node_modules/prisma/build/cli.js`).

## The problem

For every input type the generator asks whether the type can hold a field
reference (`typeNeedsGenericModelArg`). It walks the types reachable from it
with a queue, and in 7.10.1 that queue

- takes a type in again each time another field names it, although a second
  visit does nothing; and
- is emptied with `Array.prototype.shift()`, which on an array of this size may
  move all the rest one place down, every time.

The work grows with the square of the schema, and whether V8 moves the array is
a matter of the heap's state at that moment. So the same schema took between 20
and 175 seconds in CI, and every job that needs the client pays for it. On the
schema of the finished PM module one run took 681 seconds, nearly all of it in
this one function.

## The change

A type enters the queue once, and an index walks the queue instead of `shift()`.
Prisma made the same change after 7.10.1 (read in `prisma@7.11.0-dev.18`).

On the finished module's schema a run takes 31 seconds, and the generated client
is the same, byte for byte.

## When Prisma is updated

A Prisma with the change in it does not take the patch: `npm ci` stops in
`patch-package` with "Maybe this means your patch file is no longer necessary".
Delete the patch file then. `patches/.gitkeep` stays.
