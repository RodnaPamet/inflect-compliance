/**
 * A v1 route's query parameters, parsed by the route's own schema (Islestone
 * module A37b; Islestone's `src/lib/api/v1/query.ts`, same licensor). Strict:
 * an unknown parameter is a 400, so a misspelled filter is never silently
 * ignored. `cf.<fieldId>` conditions are the work-item list's and are read
 * apart (`splitListQuery`).
 */
import type { NextRequest } from 'next/server';
import type { z } from 'zod';

export function parseQuery<T extends z.ZodType>(req: NextRequest, schema: T): z.infer<T> {
    const entries = [...req.nextUrl.searchParams.entries()].filter(([k]) => !k.startsWith('cf.'));
    return schema.parse(Object.fromEntries(entries));
}
