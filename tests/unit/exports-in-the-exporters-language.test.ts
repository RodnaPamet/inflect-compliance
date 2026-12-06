/**
 * CSV exports in the exporter's language (#5996, owner decision 2026-11-28).
 *
 * A CSV is a data file before it is a document: its column names and coded
 * values (a status, Yes/No) are a contract with whatever reads it, and stay
 * English. The catalogue text in its cells (a control's name, a requirement's
 * title) is written in the language of the person who downloads it, read from
 * the same cookie the pages read. A non-English file starts with a UTF-8 BOM,
 * so Excel opens the Cyrillic as Cyrillic; an English file keeps its bytes.
 */
import { NextRequest } from 'next/server';

import { UTF8_BOM, csvForLocale } from '@/lib/csv/format-csv';

const getOrgCtxMock = jest.fn();
const portfolio = {
    getPortfolioSummary: jest.fn(),
    getPortfolioTenantHealth: jest.fn(),
    getNonPerformingControls: jest.fn(),
    getCriticalRisksAcrossOrg: jest.fn(),
    getOverdueEvidenceAcrossOrg: jest.fn(),
};
const getSoAMock = jest.fn();

jest.mock('@/app-layer/context', () => ({
    getOrgCtx: (...a: unknown[]) => getOrgCtxMock(...a),
}));
jest.mock('@/app-layer/usecases/portfolio', () => ({
    getPortfolioSummary: (...a: unknown[]) => portfolio.getPortfolioSummary(...a),
    getPortfolioTenantHealth: (...a: unknown[]) => portfolio.getPortfolioTenantHealth(...a),
    getNonPerformingControls: (...a: unknown[]) => portfolio.getNonPerformingControls(...a),
    getCriticalRisksAcrossOrg: (...a: unknown[]) => portfolio.getCriticalRisksAcrossOrg(...a),
    getOverdueEvidenceAcrossOrg: (...a: unknown[]) => portfolio.getOverdueEvidenceAcrossOrg(...a),
}));
jest.mock('@/app-layer/usecases/soa', () => ({
    getSoA: (...a: unknown[]) => getSoAMock(...a),
}));
jest.mock('@/lib/security/permission-middleware', () => ({
    requirePermission:
        (_key: string, handler: (req: unknown, args: unknown, ctx: unknown) => unknown) =>
        (req: unknown, args: unknown) =>
            handler(req, args, { tenantId: 't1', tenantSlug: 'acme', userId: 'u1' }),
}));
jest.mock('@/app-layer/events/audit', () => ({ logEvent: jest.fn() }));
jest.mock('@/lib/db-context', () => ({
    runInTenantContext: jest.fn(async (_ctx: unknown, fn: (db: unknown) => unknown) => fn({})),
}));

import { GET as portfolioExport } from '@/app/api/org/[orgSlug]/portfolio/export/route';
import { GET as soaExport } from '@/app/api/t/[tenantSlug]/reports/soa/export.csv/route';

const CATALOGUE_CONTROL = 'Access control';
const CATALOGUE_CONTROL_BG = 'Контрол на достъпа';
const CATALOGUE_REQUIREMENT = 'Policies for information security';
const CATALOGUE_REQUIREMENT_BG = 'Политики за сигурност на информацията';

function request(url: string, locale?: string): NextRequest {
    const headers = locale ? { cookie: `inflect_locale=${locale}` } : undefined;
    return new NextRequest(new URL(url, 'http://localhost:3000'), { headers });
}

/**
 * A response's bytes, as a file on disk would hold them. `Response.text()`
 * decodes as UTF-8 and drops a leading BOM, so it cannot see one.
 */
async function download(res: Response): Promise<{ bom: boolean; body: string }> {
    const bytes = Buffer.from(await res.arrayBuffer());
    const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    return { bom, body: bytes.subarray(bom ? 3 : 0).toString('utf8') };
}

describe('csvForLocale', () => {
    it('leaves an English file as it was, and marks any other with a BOM', () => {
        expect(csvForLocale('a,b', 'en')).toBe('a,b');
        expect(csvForLocale('a,b', 'bg')).toBe(`${UTF8_BOM}a,b`);
    });
});

describe('the org portfolio CSV', () => {
    beforeEach(() => {
        getOrgCtxMock.mockResolvedValue({
            orgSlug: 'acme-org',
            permissions: { canExportReports: true, canDrillDown: true },
        });
        portfolio.getPortfolioSummary.mockResolvedValue({
            organizationSlug: 'acme-org',
            generatedAt: '2026-11-28T00:00:00Z',
            tenants: { total: 1, snapshotted: 1, pending: 0 },
            controls: { applicable: 1, implemented: 0, coveragePercent: 0 },
            risks: { total: 0, open: 0, critical: 0, high: 0 },
            evidence: { overdue: 0, dueSoon7d: 0 },
            policies: { overdueReview: 0 },
            tasks: { overdue: 0 },
            findings: { open: 0 },
            rag: { green: 0, amber: 0, red: 0, pending: 1 },
        });
        portfolio.getPortfolioTenantHealth.mockResolvedValue([]);
        portfolio.getNonPerformingControls.mockResolvedValue([
            { tenantName: 'Alpha', tenantSlug: 'alpha', name: CATALOGUE_CONTROL, code: 'A.5.15', status: 'NOT_STARTED', updatedAt: '2026-11-27' },
            { tenantName: 'Alpha', tenantSlug: 'alpha', name: 'Our own badge rule', code: 'X-1', status: 'NOT_STARTED', updatedAt: '2026-11-27' },
        ]);
        portfolio.getCriticalRisksAcrossOrg.mockResolvedValue([]);
        portfolio.getOverdueEvidenceAcrossOrg.mockResolvedValue([]);
    });

    const params = { params: Promise.resolve({ orgSlug: 'acme-org' }) };

    it('writes a catalogue control in Bulgarian for a Bulgarian exporter, with the labels in English', async () => {
        const { bom, body } = await download(await portfolioExport(request('/api/org/acme-org/portfolio/export', 'bg'), params));
        expect(bom).toBe(true);
        expect(body).toContain(`Alpha,alpha,${CATALOGUE_CONTROL_BG},A.5.15,NOT_STARTED`);
        // A name somebody wrote is not catalogue text.
        expect(body).toContain('Alpha,alpha,Our own badge rule,X-1');
        expect(body).toContain('# Non-Performing Controls');
        expect(body).toContain('Tenant,Slug,Control,Code,Status,Updated At');
    });

    it('is unchanged for an English exporter, and for one with no language', async () => {
        for (const locale of ['en', undefined]) {
            const { bom, body } = await download(await portfolioExport(request('/api/org/acme-org/portfolio/export', locale), params));
            expect(bom).toBe(false);
            expect(body).toContain(`Alpha,alpha,${CATALOGUE_CONTROL},A.5.15,NOT_STARTED`);
        }
    });
});

describe('the SoA CSV', () => {
    beforeEach(() => {
        getSoAMock.mockResolvedValue({
            framework: 'ISO27001',
            hasStatementOfApplicability: true,
            entries: [
                {
                    requirementCode: 'A.5.1',
                    requirementTitle: CATALOGUE_REQUIREMENT,
                    section: null,
                    applicable: true,
                    justification: 'Our reasons',
                    implementationStatus: 'IMPLEMENTED',
                    mappedControls: [{ code: 'A.5.15', title: CATALOGUE_CONTROL, owner: null, frequency: null }],
                    evidenceCount: 0,
                    openTaskCount: 0,
                    lastTestResult: null,
                },
            ],
        });
    });

    const params = { params: Promise.resolve({ tenantSlug: 'acme' }) };

    it('writes the requirement and control names in Bulgarian, the columns and coded values in English', async () => {
        const { bom, body } = await download(await soaExport(request('/api/t/acme/reports/soa/export.csv', 'bg'), params));
        expect(bom).toBe(true);
        const [header, row] = body.split('\r\n');
        expect(header.split(',')[0]).toBe('AnnexAKey');
        expect(row).toContain(`A.5.1,${CATALOGUE_REQUIREMENT_BG},`);
        expect(row).toContain(`A.5.15 ${CATALOGUE_CONTROL_BG}`);
        expect(row).toContain(',Yes,Our reasons,IMPLEMENTED,');
    });

    it('is unchanged in English', async () => {
        const { bom, body } = await download(await soaExport(request('/api/t/acme/reports/soa/export.csv', 'en'), params));
        expect(bom).toBe(false);
        expect(body.startsWith('AnnexAKey,')).toBe(true);
        expect(body).toContain(`A.5.1,${CATALOGUE_REQUIREMENT},`);
        expect(body).toContain(`A.5.15 ${CATALOGUE_CONTROL}`);
    });
});
