/**
 * Infleqt Audit 4Un (#6457): "Export to Excel" on both request lists.
 *
 *   • a click fetches the export's address as given (the list's state is its
 *     query) and saves the file under the server's name;
 *   • a refusal is worded in the reader's language by its reason, never saved
 *     as a file of JSON;
 *   • with nothing on screen the button is off.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, Record<string, string>>;
    return { useTranslations: (ns: string) => (key: string) => en[ns]?.[key] ?? key, useLocale: () => 'en' };
});

const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => toast,
}));

import { ExportExcelButton, exportRefusalReason, fileNameOf } from '@/components/evidence-requests/ExportExcelButton';
import { listExportQuery, REQUEST_FILTER_KEYS } from '@/lib/audit-evidence-requests/list-filter';

const en = require('../../messages/en.json') as { evidenceRequestExport: Record<string, string> };

const fetchMock = jest.fn();
const createObjectURL = jest.fn(() => 'blob:x');
const revokeObjectURL = jest.fn();

beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = fetchMock as unknown as typeof fetch;
    Object.assign(URL, { createObjectURL, revokeObjectURL });
});
afterEach(cleanup);

function refusal(reason: string) {
    return {
        ok: false,
        status: 409,
        json: async () => ({ error: { code: 'CONFLICT', message: 'refused', details: { reason } } }),
    };
}

describe('Export to Excel', () => {
    const href =
        '/api/t/acme/audits/evidence-requests/export/xlsx?' +
        listExportQuery(REQUEST_FILTER_KEYS, { state: { tag: ['cash'] }, search: 'bank', view: 'MINE', showFinished: false });

    it('fetches the list-state address and saves the file under the server’s name', async () => {
        const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        fetchMock.mockResolvedValue({
            ok: true,
            blob: async () => new Blob(['x']),
            headers: new Headers({ 'Content-Disposition': 'attachment; filename="evidence-requests-2026-12-21.xlsx"' }),
        });
        render(<ExportExcelButton id="x" href={href} />);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: en.evidenceRequestExport.label }));
        });
        expect(fetchMock).toHaveBeenCalledWith(href);
        expect(href).toContain('tag=cash');
        expect(href).toContain('q=bank');
        expect(href).toContain('view=MINE');
        expect(createObjectURL).toHaveBeenCalledTimes(1);
        expect(click).toHaveBeenCalledTimes(1);
        expect(toast.error).not.toHaveBeenCalled();
        click.mockRestore();
    });

    it.each([
        ['EXPORT_TOO_LARGE', 'tooLarge'],
        ['NOTHING_TO_EXPORT', 'nothing'],
        ['SOMETHING_ELSE', 'failed'],
    ])('words a %s refusal and saves nothing', async (reason, key) => {
        fetchMock.mockResolvedValue(refusal(reason));
        render(<ExportExcelButton id="x" href={href} />);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: en.evidenceRequestExport.label }));
        });
        expect(toast.error).toHaveBeenCalledWith(en.evidenceRequestExport[key]);
        expect(createObjectURL).not.toHaveBeenCalled();
    });

    it('is off with nothing on screen', () => {
        render(<ExportExcelButton id="x" href={href} disabled />);
        expect(screen.getByRole('button', { name: en.evidenceRequestExport.label })).toBeDisabled();
    });

    it('reads a refusal’s reason and the file name', () => {
        expect(exportRefusalReason({ error: { details: { reason: 'EXPORT_TOO_LARGE' } } })).toBe('EXPORT_TOO_LARGE');
        expect(exportRefusalReason(null)).toBeNull();
        expect(fileNameOf("attachment; filename*=UTF-8''requests%202026.xlsx", 'f.xlsx')).toBe('requests 2026.xlsx');
        expect(fileNameOf(null, 'f.xlsx')).toBe('f.xlsx');
    });
});
