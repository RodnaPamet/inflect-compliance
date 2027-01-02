/**
 * A margin's two files (Infleqt Audit 8e): each button fetches its own address, saves what came
 * back under the server's name, and says a refusal in words rather than saving it.
 */
import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => 'en'));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useTenantContext: () => ({ tenantId: 't-1', userId: 'u-1', tenantSlug: 'acme' }),
}));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));
const mockSaveBlob = jest.fn();
jest.mock('@/lib/save-blob', () => ({ saveBlob: (...said: unknown[]) => mockSaveBlob(...said) }));

import { ExportMargin } from '@/app/t/[tenantSlug]/(app)/audits/profitability/[runId]/MarginExport';
import en from '../../messages/en.json';

let asked: string[];
let reply: (url: string) => { status: number; json: unknown; name?: string };
beforeEach(() => {
    asked = [];
    mockSaveBlob.mockClear();
    mockToast.error.mockClear();
    global.fetch = jest.fn(async (url: string) => {
        asked.push(String(url));
        const { status, json, name } = reply(String(url));
        return { ok: status < 300, status, json: async () => json, blob: async () => new Blob(['x']), headers: new Headers({ 'content-disposition': `attachment; filename="${name ?? 'x'}"` }) };
    }) as never;
});
afterEach(cleanup);

const press = (id: string) => fireEvent.click(document.getElementById(id)!);
const result = en.auditProfitability.result;

describe('the files of a margin', () => {
    it('saves the Excel file and the PDF from their own addresses', async () => {
        reply = (url) => ({ status: 200, json: {}, name: url.endsWith('/export') ? 'margin-3.xlsx' : 'margin-3.pdf' });
        render(<ExportMargin runId="r-3" />);
        expect(screen.getByText(result.excel)).toBeTruthy();
        expect(screen.getByText(result.pdf)).toBeTruthy();
        press('margin-export-excel');
        await waitFor(() => expect(mockSaveBlob).toHaveBeenCalledWith(expect.anything(), 'margin-3.xlsx'));
        press('margin-export-pdf');
        await waitFor(() => expect(mockSaveBlob).toHaveBeenCalledWith(expect.anything(), 'margin-3.pdf'));
        expect(asked).toEqual(['/api/t/acme/audits/inventory/runs/r-3/export', '/api/t/acme/audits/inventory/runs/r-3/report']);
    });

    it('says a refusal in words and saves nothing', async () => {
        reply = () => ({ status: 403, json: { error: { details: { reason: 'NOT_FIELDWORK' } } } });
        render(<ExportMargin runId="r-3" />);
        press('margin-export-pdf');
        await waitFor(() => expect(mockToast.error).toHaveBeenCalledWith(result.pdfRefused.replace('{why}', en.auditProfitability.refused.NOT_FIELDWORK)));
        expect(mockSaveBlob).not.toHaveBeenCalled();
    });
});
