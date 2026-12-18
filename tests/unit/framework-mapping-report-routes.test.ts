/**
 * The framework route's two mapping-report actions, at the HTTP boundary:
 *
 *   - `?action=traceability&requirement=<code>` → `traceRequirement`;
 *   - `?action=gap-analysis&against=<key>`      → `compareFrameworks`.
 *
 * What is held here is the boundary's own work: the context is built first
 * (so another tenant, refused there, reaches no usecase), each action reaches
 * its usecase with the framework from the PATH and the parameter from the
 * query, a missing or oversized parameter is a 400 that reaches nothing, and
 * the usecase's refusals (a custom role without `frameworks.view`, an unknown
 * requirement) come back as their own status. The usecases' behaviour is the
 * integration suite's (`framework-mapping-reports.test.ts`).
 */
import type { RequestContext } from '@/app-layer/types';

const traceRequirement = jest.fn();
const compareFrameworks = jest.fn();
let ctxFactory: () => Promise<RequestContext>;

jest.mock('@/app-layer/context', () => ({
    getTenantCtx: jest.fn(async () => ctxFactory()),
}));
jest.mock('@/app-layer/usecases/framework', () => ({
    ...jest.requireActual('@/app-layer/usecases/framework'),
    traceRequirement: (...args: unknown[]) => traceRequirement(...args),
    compareFrameworks: (...args: unknown[]) => compareFrameworks(...args),
}));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/t/[tenantSlug]/frameworks/[frameworkKey]/route';
import { makeRequestContext } from '../helpers/make-context';
import { forbidden, notFound } from '@/lib/errors/types';
import { assertCanViewFrameworks } from '@/app-layer/policies/framework.policies';

function get(query: string) {
    const req = new NextRequest(`http://localhost/api/t/acme/frameworks/AIUC-1?${query}`);
    return GET(req, { params: Promise.resolve({ tenantSlug: 'acme', frameworkKey: 'AIUC-1' }) });
}

beforeEach(() => {
    traceRequirement.mockReset();
    compareFrameworks.mockReset();
    ctxFactory = async () => makeRequestContext('READER');
});

describe('?action=traceability', () => {
    it('reaches traceRequirement with the path framework and the query requirement', async () => {
        traceRequirement.mockResolvedValue({ findings: [], depthLimited: true });
        const res = await get('action=traceability&requirement=E015');

        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ findings: [], depthLimited: true });
        expect(traceRequirement).toHaveBeenCalledWith(expect.objectContaining({ role: 'READER' }), 'AIUC-1', 'E015');
    });

    it.each([
        ['missing', 'action=traceability'],
        ['blank', 'action=traceability&requirement=%20%20'],
        ['oversized', `action=traceability&requirement=${'x'.repeat(201)}`],
    ])('refuses a %s requirement with a 400 and reaches nothing', async (_label, query) => {
        const res = await get(query);
        expect(res.status).toBe(400);
        expect(traceRequirement).not.toHaveBeenCalled();
    });

    it('answers an unknown requirement 404', async () => {
        traceRequirement.mockRejectedValue(notFound('Requirement not found'));
        expect((await get('action=traceability&requirement=NOPE')).status).toBe(404);
    });
});

describe('?action=gap-analysis', () => {
    it('reaches compareFrameworks with the path framework and the query framework', async () => {
        compareFrameworks.mockResolvedValue({ entries: [], depthLimited: false });
        const res = await get('action=gap-analysis&against=ISO42001-2023');

        expect(res.status).toBe(200);
        expect(compareFrameworks).toHaveBeenCalledWith(expect.any(Object), 'AIUC-1', 'ISO42001-2023');
    });

    it.each([
        ['missing', 'action=gap-analysis'],
        ['blank', 'action=gap-analysis&against='],
        ['oversized', `action=gap-analysis&against=${'k'.repeat(201)}`],
    ])('refuses a %s framework with a 400 and reaches nothing', async (_label, query) => {
        const res = await get(query);
        expect(res.status).toBe(400);
        expect(compareFrameworks).not.toHaveBeenCalled();
    });

    it('answers an unknown framework 404', async () => {
        compareFrameworks.mockRejectedValue(notFound('Framework not found'));
        expect((await get('action=gap-analysis&against=NOPE')).status).toBe(404);
    });
});

describe('authorization', () => {
    it('reaches no usecase when the context refuses the caller (another tenant)', async () => {
        ctxFactory = async () => {
            throw forbidden('cross_tenant_access_denied');
        };
        expect((await get('action=traceability&requirement=E015')).status).toBe(403);
        expect((await get('action=gap-analysis&against=ISO42001-2023')).status).toBe(403);
        expect(traceRequirement).not.toHaveBeenCalled();
        expect(compareFrameworks).not.toHaveBeenCalled();
    });

    it('is refused (403) for a custom role without frameworks.view, through the usecases\u2019 own policy', async () => {
        const noView = makeRequestContext('READER');
        noView.appPermissions.frameworks.view = false;
        ctxFactory = async () => noView;
        // The real policy, as the real usecases call it first.
        traceRequirement.mockImplementation(async (ctx: RequestContext) => assertCanViewFrameworks(ctx));
        compareFrameworks.mockImplementation(async (ctx: RequestContext) => assertCanViewFrameworks(ctx));

        expect((await get('action=traceability&requirement=E015')).status).toBe(403);
        expect((await get('action=gap-analysis&against=ISO42001-2023')).status).toBe(403);
    });
});
