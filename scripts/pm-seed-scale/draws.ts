/**
 * Draws made in SQL (Islestone module A41a), for the seed parts written as one
 * `INSERT … SELECT` over the workspace's items or pages. A row's own id settles
 * every draw, so the same shape gives the same rows every night, as the named
 * streams of `./random.ts` do for the parts that write row by row.
 */
import { Prisma } from '@prisma/client';

/** A whole number from 0 to `n - 1`. `salt` tells one draw about a row from the next. */
export const draw = (id: Prisma.Sql, salt: number, n: number): Prisma.Sql => Prisma.sql`(mod(hashtextextended(${id}, ${salt}::bigint) & 9223372036854775807, ${n}::bigint))::int`;

/** An id shaped as the product's (25 characters, starting with `c`), derived from another row's. */
export const idFrom = (id: Prisma.Sql, salt: string): Prisma.Sql => Prisma.sql`('c' || substr(md5(${id} || ${salt}), 1, 24))`;

/** One of `users`, drawn: the first (the heavy member) `heavyIn1000` times in a thousand, the rest evenly. */
export const drawUser = (users: readonly string[], id: Prisma.Sql, salt: number, heavyIn1000: number): Prisma.Sql =>
    Prisma.sql`(${[...users]}::text[])[CASE WHEN ${draw(id, salt, 1000)} < ${heavyIn1000} THEN 1 ELSE 2 + ${draw(id, salt + 1, Math.max(1, users.length - 1))} END]`;

/**
 * Whether what was drawn comes to about what was meant: within `share` of it, and of few,
 * within what chance alone may do (four times the root: fewer than one workspace in ten
 * thousand goes past it). Fifty small workspaces are checked at once.
 */
export const isAbout = (drawn: number, meant: number, share: number): boolean => Math.abs(drawn - meant) <= Math.max(meant * share, 4 * Math.sqrt(meant));
