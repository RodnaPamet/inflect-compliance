/**
 * A workspace owner's module export, collected into one file (Inflect Business
 * P12.3c): every page in order, or no file at all.
 */
import {
    MODULE_EXPORT_MAX_PAGES,
    collectModuleExport,
    moduleExportFileName,
    type ModuleExportCollection,
} from '@/app/t/[tenantSlug]/(app)/admin/modules/module-export-file';

function page(rows: number[], nextCursor: string | null, over: Record<string, unknown> = {}) {
    return {
        contract: 'inflect-crm-export/1',
        module: 'CRM',
        kind: 'accounts',
        phase: 'ACTIVE',
        exportedAt: '2026-12-19T10:00:00.000Z',
        rows: rows.map((id) => ({ id: `r${id}` })),
        nextCursor,
        ...over,
    };
}

const answer = (body: unknown, status = 200) =>
    ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

/** The rows of the file as somebody who opens it reads them. */
async function rowsOf(result: ModuleExportCollection): Promise<{ id: string }[]> {
    if (!result.ok) throw new Error(result.kind);
    return JSON.parse(`[${await new Blob([...result.file.rows]).text()}]`) as { id: string }[];
}

describe('collectModuleExport', () => {
    it('reads every page in order and makes one file', async () => {
        const asked: (string | null)[] = [];
        const pages = [page([1, 2], 'c1'), page([3], 'c2'), page([4], null)];
        const progress: number[] = [];
        const result = await collectModuleExport(
            'CRM',
            'accounts',
            async (cursor) => {
                asked.push(cursor);
                return answer(pages[asked.length - 1]);
            },
            (n) => progress.push(n),
        );
        expect(asked).toEqual([null, 'c1', 'c2']);
        expect(progress).toEqual([2, 3, 4]);
        expect(result).toMatchObject({
            ok: true,
            file: { contract: 'inflect-crm-export/1', module: 'CRM', kind: 'accounts', exportedAt: '2026-12-19T10:00:00.000Z', rowCount: 4 },
        });
        expect(await rowsOf(result)).toEqual([{ id: 'r1' }, { id: 'r2' }, { id: 'r3' }, { id: 'r4' }]);
    });

    it('an empty kind is a file of no rows, not a refusal', async () => {
        const result = await collectModuleExport('CRM', 'accounts', async () => answer(page([], null)));
        expect(result).toMatchObject({ ok: true, file: { rowCount: 0, rows: [] } });
        expect(await rowsOf(result)).toEqual([]);
    });

    it('keeps the text of a long kind as pieces, and loses nothing between two', async () => {
        const long = 'x'.repeat(1024 * 1024);
        let n = 0;
        const result = await collectModuleExport('CRM', 'accounts', async () => {
            n += 1;
            return answer(page([], n < 10 ? `c${n}` : null, { rows: [{ id: `r${n}`, long }] }));
        });
        expect(result.ok && result.file.rows.length).toBeGreaterThan(1);
        expect((await rowsOf(result)).map((r) => r.id)).toEqual(Array.from({ length: 10 }, (_, i) => `r${i + 1}`));
    });

    it('a refusal part way makes no file and hands back the server body', async () => {
        const refusal = { error: { message: 'This module’s records cannot be exported now.' } };
        let n = 0;
        const result = await collectModuleExport('CRM', 'accounts', async () =>
            ++n === 1 ? answer(page([1], 'c1')) : answer(refusal, 409),
        );
        expect(result).toEqual({ ok: false, kind: 'REFUSED', body: refusal });
    });

    it('a server error keeps no body', async () => {
        const result = await collectModuleExport('CRM', 'accounts', async () => answer({ secret: 'x' }, 500));
        expect(result).toEqual({ ok: false, kind: 'REFUSED', body: null });
    });

    it('a network failure, an unreadable page or a page of another export is FAILED', async () => {
        await expect(
            collectModuleExport('CRM', 'accounts', async () => {
                throw new Error('offline');
            }),
        ).resolves.toEqual({ ok: false, kind: 'FAILED' });
        await expect(collectModuleExport('CRM', 'accounts', async () => answer({ rows: 'no' }))).resolves.toEqual({
            ok: false,
            kind: 'FAILED',
        });
        await expect(
            collectModuleExport('CRM', 'accounts', async () => answer(page([1], null, { kind: 'leads' }))),
        ).resolves.toEqual({ ok: false, kind: 'FAILED' });
        await expect(
            collectModuleExport('CRM', 'accounts', async () => answer(page([1], null, { module: 'ERP' }))),
        ).resolves.toEqual({ ok: false, kind: 'FAILED' });
    });

    it('a contract that changes between pages is FAILED', async () => {
        let n = 0;
        const result = await collectModuleExport('CRM', 'accounts', async () =>
            ++n === 1 ? answer(page([1], 'c1')) : answer(page([2], null, { contract: 'inflect-crm-export/2' })),
        );
        expect(result).toEqual({ ok: false, kind: 'FAILED' });
    });

    it('a cursor the export already gave is FAILED, never a loop', async () => {
        let n = 0;
        const result = await collectModuleExport('CRM', 'accounts', async () => answer(page([++n], n % 2 ? 'a' : 'b')));
        expect(result).toEqual({ ok: false, kind: 'FAILED' });
        expect(n).toBe(3);
    });

    it('more pages than the cap is TOO_LARGE, with no file', async () => {
        let n = 0;
        const result = await collectModuleExport('CRM', 'accounts', async () => answer(page([n], `c${++n}`)));
        expect(result).toEqual({ ok: false, kind: 'TOO_LARGE' });
        expect(n).toBe(MODULE_EXPORT_MAX_PAGES);
    });
});

describe('moduleExportFileName', () => {
    it('names the module, the kind and the day read', () => {
        expect(moduleExportFileName({ module: 'CRM', kind: 'quote-revisions', exportedAt: '2026-12-19T23:59:00.000Z' })).toBe(
            'crm-quote-revisions-2026-12-19.json',
        );
    });

    it('keeps a strange kind to letters, digits and hyphens', () => {
        expect(moduleExportFileName({ module: 'CRM', kind: '../x y', exportedAt: 'later' })).toBe('crm-xy-export.json');
        expect(moduleExportFileName({ module: 'ERP', kind: '///', exportedAt: '2026-01-02' })).toBe('erp-records-2026-01-02.json');
    });
});
