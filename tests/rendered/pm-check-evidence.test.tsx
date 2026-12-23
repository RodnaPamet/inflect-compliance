/**
 * The files of a check's result on a record's page (Islestone module A32e; the
 * evidence block of Islestone's sub-phase 4.5b, same licensor, its owner decisions
 * 477 and 551):
 *
 *   1. A check that asks for evidence and has none shows the block; the file goes to
 *      the check's own upload address, and the list and the record are read again.
 *   2. A check that has files says how many and reads them only when asked; a file is
 *      downloaded, checked again and taken away at the record's addresses.
 *   3. A reader who may attach nothing is offered nothing.
 *   4. Without attachments the card offers no evidence and says so in the gap.
 *   5. The same words in Bulgarian.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/checklists/records/rec-1',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn() };
const mockUndo = jest.fn();
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast, useToastWithUndo: () => mockUndo }));
const mockReads: Record<string, unknown> = {};
const mockAsked: string[] = [];
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (url: string) => {
        mockAsked.push(url);
        if (!(url in mockReads)) throw new Error(`unexpected read ${url}`);
        return mockReads[url];
    },
}));
const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({ ...jest.requireActual('@/lib/pm/data/api-client'), pmSend: (...args: unknown[]) => mockSend(...args) }));

type Handler = (file: { id: string }, detail: unknown) => void;
const mockUppy = { options: null as unknown, tus: null as unknown, files: new Map<string, { id: string; name: string }>(), on: new Map<string, Handler>() };
jest.mock('@uppy/tus', () => ({ __esModule: true, default: class Tus {} }));
jest.mock('@uppy/core', () => ({
    __esModule: true,
    default: class {
        constructor(options: unknown) {
            mockUppy.options = options;
        }
        use(_plugin: unknown, options: unknown) {
            mockUppy.tus = options;
        }
        on(event: string, handler: Handler) {
            mockUppy.on.set(event, handler);
        }
        addFile(file: { name: string }) {
            const id = `uppy-${file.name}`;
            mockUppy.files.set(id, { id, name: file.name });
            return id;
        }
        getFile(id: string) {
            return mockUppy.files.get(id);
        }
        removeFile(id: string) {
            mockUppy.files.delete(id);
        }
        destroy() {
            mockUppy.files.clear();
        }
    },
}));

import { CheckCard, type CheckCardProps } from '@/components/pm/checklists/record/CheckCard';
import type { ChecklistRecordCheckData, EvidenceCounts, ResultGap } from '@/lib/pm/checklists/record-types';
import type { AttachmentData } from '@/lib/pm/files/attachments';

const RECORD = '/api/t/acme/pm/checklist-records/rec-1';
const EVIDENCE = `${RECORD}/results/chk-1/attachments`;
const file = (id: string, over: Partial<AttachmentData> = {}): AttachmentData => ({
    id,
    fileName: `${id}.pdf`,
    byteCount: 1536,
    state: 'available',
    preview: 'pdf',
    thumbnail: false,
    imageWidth: null,
    imageHeight: null,
    createdAt: '2027-01-13T10:00:00.000Z',
    createdBy: { id: 'u-bo', name: 'Bo' },
    removable: true,
    allowed: false,
    allowable: false,
    recheckable: false,
    ...over,
});
const list = (attachments: AttachmentData[], attach = true) => ({ checkResultId: 'res-1', attachments, viewer: { attach } });
const check = (evidence: Partial<EvidenceCounts>, gaps: ResultGap[] = [], evidenceRequired = true): ChecklistRecordCheckData => ({
    id: 'chk-1',
    checkKey: 'k1',
    title: 'Photo of the lock',
    guidance: null,
    evidenceRequired,
    failNeedsWorkItem: false,
    notApplicableAllowed: true,
    workItemTypeId: null,
    result: { id: 'res-1', value: 'PASSED', remark: null, workItem: null, workItemOpenedHere: false, recordedByUserId: 'u-bo', recordedAt: '2027-01-13T10:05:00.000Z', version: 1, evidence: { available: 0, checking: 0, held: 0, ...evidence }, gaps },
});
const show = (over: Partial<CheckCardProps> & Pick<CheckCardProps, 'check'>) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <ul>
                <CheckCard recordId="rec-1" files readOnly={false} saving={false} retrying={false} conflict={null} nameOf={() => 'Bo'} onSave={jest.fn()} onFailureItem={jest.fn()} onKeepTheirs={jest.fn()} {...over} />
            </ul>
        </SWRConfig>,
    );

beforeEach(() => {
    mockLocale = 'en';
    jest.clearAllMocks();
    mockAsked.length = 0;
    for (const key of Object.keys(mockReads)) delete mockReads[key];
    mockSend.mockResolvedValue({});
    Object.assign(mockUppy, { options: null, tus: null, files: new Map(), on: new Map() });
});

describe("a check's evidence", () => {
    it('is asked for where the check needs it, and goes to the check itself', async () => {
        mockReads[EVIDENCE] = list([]);
        const { container } = show({ check: check({}, ['EVIDENCE_REQUIRED']) });
        expect(screen.getByText('Evidence is needed: add a photo or a file.')).toBeInTheDocument();
        expect(await screen.findByText('No evidence yet.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Add evidence to Photo of the lock' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        const input = screen.getByTestId('pm-attach-input');
        expect(input).toHaveAttribute('accept', 'image/*,application/pdf');
        fireEvent.change(input, { target: { files: [new File(['four'], 'lock.pdf', { type: 'application/pdf' })] } });
        await screen.findByRole('progressbar', { name: 'Uploading lock.pdf' });
        expect(mockUppy.tus).toMatchObject({ endpoint: `${RECORD}/results/chk-1/uploads`, allowedMetaFields: ['filename'] });
        mockReads[EVIDENCE] = list([file('lock', { state: 'checking' })]);
        act(() => mockUppy.on.get('upload-success')!(mockUppy.files.get('uppy-lock.pdf')!, { uploadURL: `${RECORD}/results/chk-1/uploads/up-1` }));
        expect(await screen.findByText('Checking for malware…')).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByRole('list', { name: 'Files being uploaded' })).toBeNull());
    });

    it('is read only when asked for, and acted on at the record’s addresses', async () => {
        mockReads[EVIDENCE] = list([file('plan'), file('bad', { fileName: 'bad.exe', state: 'quarantined', preview: null, recheckable: true })]);
        show({ check: check({ available: 1, held: 1 }) });
        expect(mockAsked).toEqual([]);
        fireEvent.click(screen.getByRole('button', { name: '2 evidence files of Photo of the lock' }));
        const [plan, bad] = within(await screen.findByRole('list', { name: 'Evidence of Photo of the lock' })).getAllByRole('listitem');
        expect(within(plan!).getByRole('link', { name: 'Download plan.pdf' })).toHaveAttribute('href', `${RECORD}/files/plan?as=download`);
        fireEvent.click(await within(bad!).findByRole('button', { name: 'Check again: bad.exe' }, { timeout: 5_000 }));
        await waitFor(() => expect(mockSend).toHaveBeenCalledWith('POST', `${RECORD}/files/bad/recheck`, {}));
        fireEvent.click(within(plan!).getByRole('button', { name: 'Remove plan.pdf' }));
        await waitFor(() => expect(screen.queryByText('plan.pdf')).toBeNull());
        const undo = mockUndo.mock.calls[0]![0] as { action: () => Promise<unknown> };
        await act(async () => void (await undo.action()));
        expect(mockSend).toHaveBeenLastCalledWith('DELETE', `${EVIDENCE}/plan`);
    });

    it('is offered to nobody the server lets attach nothing', async () => {
        mockReads[EVIDENCE] = list([file('plan', { removable: false })], false);
        show({ check: check({ available: 1 }), readOnly: true });
        fireEvent.click(screen.getByRole('button', { name: '1 evidence file of Photo of the lock' }));
        expect(await screen.findByRole('link', { name: 'Download plan.pdf' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Add evidence/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Remove plan.pdf' })).toBeNull();
    });

    it('is not spoken of on a completed record without any', () => {
        show({ check: check({}, [], false), readOnly: true });
        expect(screen.queryByRole('button', { name: /vidence/ })).toBeNull();
        expect(mockAsked).toEqual([]);
    });

    it('is not offered while attachments are closed', () => {
        show({ check: check({}, ['EVIDENCE_REQUIRED']), files: false });
        expect(screen.getByText(/^Evidence is needed\. Files cannot be added to a check yet/)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /vidence/ })).toBeNull();
        expect(mockAsked).toEqual([]);
    });

    it('is worded in Bulgarian', async () => {
        mockLocale = 'bg';
        mockReads[EVIDENCE] = list([]);
        show({ check: check({}, ['EVIDENCE_REQUIRED']) });
        expect(screen.getByText('Нужни са доказателства: добавете снимка или файл.')).toBeInTheDocument();
        expect(await screen.findByRole('button', { name: 'Добавяне на доказателства към Photo of the lock' })).toBeInTheDocument();
    });
});
