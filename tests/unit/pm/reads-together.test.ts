/**
 * The browser's half of the reads of a screen in one request (`src/lib/pm/reads-together.ts`)
 * and the list both halves read (`contract/reads-together.ts`).
 */
import { repoFiles, repoRelative } from '../../helpers/repo-files';
import { gatherReads } from '@/lib/pm/reads-together';
import { READS_TOGETHER, READS_TOGETHER_ADDRESS_MAX, READS_TOGETHER_MAX, readTogetherOf } from '@/lib/modules/pm/contract/reads-together';

const ROOT = '/api/t/acme/pm';
const fetched = jest.fn();
const answered = (body: unknown, status = 200) => ({ ok: status < 400, status, url: 'x', json: async () => body });
/** The reads a request carried, or the address itself when it carried one alone. */
const readsOf = (url: string) => (url.startsWith(`${ROOT}/together?`) ? new URL(url, 'http://x').searchParams.getAll('read') : url);

beforeEach(() => {
    fetched.mockReset();
    // Each read is answered with its own name, so that a mixed-up answer shows.
    fetched.mockImplementation(async (url: string) => {
        const reads = readsOf(url);
        return Array.isArray(reads) ? answered({ answers: reads.map((read) => ({ status: 200, body: { read } })) }) : answered({ alone: reads });
    });
    global.fetch = fetched as unknown as typeof fetch;
});
const bodies = async (asked: Array<Promise<{ json(): Promise<unknown> }>>) => Promise.all((await Promise.all(asked)).map((a) => a.json()));

describe('what is asked at one moment', () => {
    it('travels in one request, and each read gets its own answer', async () => {
        const ask = gatherReads(ROOT);
        const got = await bodies([ask(`${ROOT}/labels`), ask(`${ROOT}/work-items?q=a%26b&limit=20`), ask(`${ROOT}/work-items/i1/comments`)]);
        expect(got).toEqual([{ read: 'labels' }, { read: 'work-items?q=a%26b&limit=20' }, { read: 'work-items/i1/comments' }]);
        expect(fetched).toHaveBeenCalledTimes(1);
    });

    it('goes by its own address when it is alone, and the next moment starts anew', async () => {
        const ask = gatherReads(ROOT);
        expect(await bodies([ask(`${ROOT}/labels`)])).toEqual([{ alone: `${ROOT}/labels` }]);
        expect(await bodies([ask(`${ROOT}/teams`)])).toEqual([{ alone: `${ROOT}/teams` }]);
        expect(fetched.mock.calls.map(([url]) => url as string)).toEqual([`${ROOT}/labels`, `${ROOT}/teams`]);
    });

    it('leaves alone what is not on the list, of another workspace or of another module', async () => {
        const ask = gatherReads(ROOT);
        const others = [`${ROOT}/search?q=x`, `${ROOT}/analytics/forecast`, '/api/t/beta/pm/labels', '/api/t/acme/notifications', `${ROOT}/work-items/deleted`, `${ROOT}/work-items/a%2Fb`];
        await bodies([...others.map((url) => ask(url)), ask(`${ROOT}/labels`), ask(`${ROOT}/teams`)]);
        expect(fetched.mock.calls.map(([url]) => readsOf(url as string)).sort()).toEqual([...others, ['labels', 'teams']].sort());
    });

    it('makes a second request of what does not fit in one', async () => {
        const ask = gatherReads(ROOT);
        await bodies(Array.from({ length: READS_TOGETHER_MAX + 2 }, (_, i) => ask(`${ROOT}/work-items/i${i}`)));
        expect(fetched.mock.calls.map(([url]) => readsOf(url as string).length)).toEqual([READS_TOGETHER_MAX, 2]);
        fetched.mockClear();
        const long = (n: number) => `${ROOT}/work-items/refs?ids=${String(n).repeat(1_600)}`;
        await bodies([1, 2, 3, 4, 5].map((n) => ask(long(n))));
        const lengths = fetched.mock.calls.map(([url]) => (url as string).length);
        expect(lengths).toHaveLength(2);
        expect(Math.max(...lengths)).toBeLessThan(READS_TOGETHER_ADDRESS_MAX + 100);
        fetched.mockClear();
        // One that fills a request by itself is no company for others.
        const tooLong = `${ROOT}/work-items/refs?ids=${'7'.repeat(READS_TOGETHER_ADDRESS_MAX)}`;
        await bodies([ask(tooLong), ask(`${ROOT}/labels`)]);
        expect(fetched.mock.calls.map(([url]) => url as string).sort()).toEqual([`${ROOT}/labels`, tooLong].sort());
    });
});

describe('an answer that is not good', () => {
    it('is the answer of its read alone', async () => {
        fetched.mockResolvedValueOnce(answered({ answers: [{ status: 200, body: { fine: true } }, { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Gone.' } } }] }));
        const ask = gatherReads(ROOT);
        const [good, bad] = await Promise.all([ask(`${ROOT}/labels`), ask(`${ROOT}/work-items/i1`)]);
        expect([good.ok, good.status]).toEqual([true, 200]);
        expect([bad.ok, bad.status, bad.url]).toEqual([false, 404, `${ROOT}/work-items/i1`]);
        expect(fetched).toHaveBeenCalledTimes(1);
    });

    it('a read the server does not know is asked by itself', async () => {
        fetched.mockResolvedValueOnce(answered({ answers: [{ status: 200, body: { fine: true } }, null] }));
        const ask = gatherReads(ROOT);
        expect(await bodies([ask(`${ROOT}/labels`), ask(`${ROOT}/teams`)])).toEqual([{ fine: true }, { alone: `${ROOT}/teams` }]);
    });

    it.each([400, 403, 404, 414, 431])('a %i of the request itself says nothing of its reads: each is asked alone', async (status) => {
        fetched.mockResolvedValueOnce(answered({ error: { code: 'X' } }, status));
        const ask = gatherReads(ROOT);
        expect(await bodies([ask(`${ROOT}/labels`), ask(`${ROOT}/teams`)])).toEqual([{ alone: `${ROOT}/labels` }, { alone: `${ROOT}/teams` }]);
        expect(fetched).toHaveBeenCalledTimes(3);
    });

    it.each([401, 429, 500, 503])('a %i is every read’s answer, and nothing is asked again', async (status) => {
        const body = { error: { code: 'X', message: 'Not now.' } };
        fetched.mockResolvedValueOnce(answered(body, status));
        const ask = gatherReads(ROOT);
        const got = await Promise.all([ask(`${ROOT}/labels`), ask(`${ROOT}/teams`)]);
        expect(got.map((a) => [a.ok, a.status, a.url])).toEqual([[false, status, `${ROOT}/labels`], [false, status, `${ROOT}/teams`]]);
        expect(await got[0]!.json()).toEqual(body);
        expect(fetched).toHaveBeenCalledTimes(1);
    });

    it('a request that does not get through fails each of its reads', async () => {
        fetched.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        const ask = gatherReads(ROOT);
        const got = await Promise.allSettled([ask(`${ROOT}/labels`), ask(`${ROOT}/teams`)]);
        expect(got.map((r) => r.status)).toEqual(['rejected', 'rejected']);
        expect(fetched).toHaveBeenCalledTimes(1);
    });
});

describe('the list', () => {
    const FOLDER = 'src/app/api/t/[tenantSlug]/pm/';
    const routes = repoFiles({ under: 'src/app/api', extensions: ['.ts'] })
        .map(repoRelative)
        .filter((file) => file.startsWith(FOLDER) && file.endsWith('/route.ts'))
        .map((file) => file.slice(FOLDER.length, -'/route.ts'.length));

    it('names routes of the module', () => {
        expect(READS_TOGETHER.filter((read) => !routes.includes(read))).toEqual([]);
        expect(new Set(READS_TOGETHER).size).toBe(READS_TOGETHER.length);
    });

    it('takes each of the module’s addresses for the route Next takes it for, or for none', () => {
        const mistaken = routes.flatMap((route) => {
            const known = readTogetherOf(route.replaceAll(/\[(\w+)\]/g, 'id-$1'));
            const listed = (READS_TOGETHER as readonly string[]).includes(route);
            return (known?.read ?? null) === (listed ? route : null) ? [] : [`${route} is taken for ${known?.read ?? 'none'}`];
        });
        expect(mistaken).toEqual([]);
        expect(readTogetherOf('work-items/i1/comments')).toEqual({ read: 'work-items/[workItemId]/comments', params: { workItemId: 'i1' } });
    });
});
