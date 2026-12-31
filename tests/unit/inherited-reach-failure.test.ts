/**
 * A framework whose inherited reach cannot be worked out.
 *
 * The Frameworks list's "partly covered from your other frameworks" hint runs
 * one tenant transaction per candidate framework, up to twelve at once, so on
 * a busy pool some can fail. The hint is an extra and its absence never hides
 * the row, but a framework with no hint reads exactly like one nothing
 * reaches: the failure has to be logged, and named to the caller so the page
 * can say some counts are missing.
 */
const warn = jest.fn();
jest.mock('@/lib/observability/logger', () => ({
    logger: { info: jest.fn(), warn: (...args: unknown[]) => warn(...args), error: jest.fn() },
}));

const FRAMEWORKS = [
    { id: 'fw-src', key: 'SRC', name: 'Source', sourceUrn: null },
    { id: 'fw-ok', key: 'OK', name: 'Fine', sourceUrn: null },
    { id: 'fw-bad', key: 'BAD', name: 'Failing', sourceUrn: null },
];

const db = {
    framework: {
        findMany: async () => FRAMEWORKS,
        findFirst: async ({ where }: { where: { key: string } }) => {
            if (where.key === 'BAD') {
                throw Object.assign(new Error('Transaction API error: tenant acme, SELECT secret'), {
                    name: 'PrismaClientKnownRequestError',
                    code: 'P2028',
                });
            }
            return FRAMEWORKS.find((f) => f.key === where.key) ?? null;
        },
    },
    requirementMappingSet: {
        findMany: async () => [
            { sourceFrameworkId: 'fw-src', targetFrameworkId: 'fw-ok' },
            { sourceFrameworkId: 'fw-src', targetFrameworkId: 'fw-bad' },
        ],
    },
    frameworkRequirement: {
        findMany: async ({ where }: { where: { frameworkId: string | { in: string[] } } }) =>
            typeof where.frameworkId === 'string'
                ? [{ id: 'req-ok', code: 'O-1', title: 'Target', section: null, category: null }]
                : [{ id: 'req-src', code: 'S-1', frameworkId: 'fw-src' }],
    },
    requirementMapping: {
        findMany: async () => [{
            targetRequirementId: 'req-ok',
            strength: 'INTERSECT',
            sourceRequirement: { id: 'req-src', code: 'S-1', title: 'Source', frameworkId: 'fw-src' },
        }],
    },
    controlRequirementLink: {
        findMany: async ({ where }: { where: { requirementId: { in: string[] } } }) =>
            where.requirementId.in.includes('req-src')
                ? [{ requirementId: 'req-src', control: { id: 'c1', code: 'C-1', name: 'Control', status: 'IMPLEMENTED' } }]
                : [],
    },
};
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: async (_ctx: unknown, fn: (client: unknown) => unknown) => fn(db),
}));

import { summariseInheritedReach } from '@/app-layer/usecases/framework/inherited-coverage';
import { makeRequestContext } from '../helpers/make-context';

const coverages = {
    SRC: { mapped: 1, total: 1 },
    OK: { mapped: 0, total: 1 },
    BAD: { mapped: 0, total: 1 },
};

describe('summariseInheritedReach when one framework fails', () => {
    beforeEach(() => warn.mockClear());

    it('keeps the others, names the failed one, and logs it once without the message', async () => {
        const summary = await summariseInheritedReach(makeRequestContext('READER'), coverages);

        expect(summary.reach).toEqual({ OK: 1 });
        expect(summary.failed).toEqual(['BAD']);
        // Not a bound that was hit: the cut banners say something else.
        expect(summary.truncated).toBe(false);
        expect(summary.truncatedBy).toEqual([]);

        expect(warn).toHaveBeenCalledTimes(1);
        const [, fields] = warn.mock.calls[0] as [string, Record<string, unknown>];
        expect(fields).toMatchObject({
            frameworkKey: 'BAD',
            errorName: 'PrismaClientKnownRequestError',
            errorCode: 'P2028',
        });
        expect(JSON.stringify(warn.mock.calls)).not.toContain('SELECT secret');
    });

    it('logs nothing and names nobody when every framework answers', async () => {
        const { BAD: _bad, ...rest } = coverages;
        const summary = await summariseInheritedReach(makeRequestContext('READER'), rest);
        expect(summary.failed).toEqual([]);
        expect(warn).not.toHaveBeenCalled();
    });
});
