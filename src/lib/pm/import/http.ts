/**
 * The imports' switch at the route (Islestone module A39a; Islestone's
 * `src/lib/import/http.ts`, sub-phase 5.5a, same licensor): while `PM_IMPORTS`
 * keeps imports closed, every import route answers one 404 before its
 * permission check, so a closed feature is the same answer to every caller and
 * writes no `AUTHZ_DENIED`. Jira's routes answer the same while `PM_IMPORT_JIRA`
 * keeps Jira closed (A39d).
 */
import type { NextRequest } from 'next/server';

import { notFound } from '@/lib/errors/types';

import { isPmImportsOpen, isPmJiraImportOpen } from './switch';

export function whenPmImportsOpen<A extends unknown[]>(handler: (req: NextRequest, ...rest: A) => Promise<Response>) {
    return async (req: NextRequest, ...rest: A): Promise<Response> => {
        if (!isPmImportsOpen()) throw notFound();
        return handler(req, ...rest);
    };
}

export function whenPmJiraImportsOpen<A extends unknown[]>(handler: (req: NextRequest, ...rest: A) => Promise<Response>) {
    return async (req: NextRequest, ...rest: A): Promise<Response> => {
        if (!isPmJiraImportOpen()) throw notFound();
        return handler(req, ...rest);
    };
}
