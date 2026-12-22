/**
 * The imports' switch at the route (Islestone module A39a; Islestone's
 * `src/lib/import/http.ts`, sub-phase 5.5a, same licensor): while `PM_IMPORTS`
 * keeps imports closed, every import route answers one 404 before its
 * permission check, so a closed feature is the same answer to every caller and
 * writes no `AUTHZ_DENIED`. The routes that read a connected source answer the same
 * while neither `PM_IMPORT_JIRA` (A39d) nor `PM_IMPORT_LINEAR` (A40a) opens one;
 * the usecase then asks the switch of the source it is given.
 */
import type { NextRequest } from 'next/server';

import { notFound } from '@/lib/errors/types';

import { isPmImportsOpen, isPmJiraImportOpen, isPmLinearImportOpen } from './switch';

export function whenPmImportsOpen<A extends unknown[]>(handler: (req: NextRequest, ...rest: A) => Promise<Response>) {
    return async (req: NextRequest, ...rest: A): Promise<Response> => {
        if (!isPmImportsOpen()) throw notFound();
        return handler(req, ...rest);
    };
}

export function whenPmSourceImportsOpen<A extends unknown[]>(handler: (req: NextRequest, ...rest: A) => Promise<Response>) {
    return async (req: NextRequest, ...rest: A): Promise<Response> => {
        if (!isPmJiraImportOpen() && !isPmLinearImportOpen()) throw notFound();
        return handler(req, ...rest);
    };
}
