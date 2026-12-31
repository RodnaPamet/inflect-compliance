/**
 * Infleqt Audit 4Uf (#6449) — template files the firm attaches for the client
 * (owner decisions 120-123).
 *
 *   - the firm's section lists each template with who attached it; Attach and
 *     Remove are offered only on the request's own `actions.edit`, and Remove
 *     goes through the undo toast, so nothing is deleted until its window
 *     closes; a refused upload is worded in place by its code; a full request
 *     offers no Attach;
 *   - a file found infected is named, never linked;
 *   - the shared list shows the client the file alone, linked to its own
 *     download route;
 *   - the form's Files section holds chosen files until save, marks a
 *     template for removal and keeps it again, and `applyTemplateChanges`
 *     removes then uploads, naming what did not go through.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests/r-1',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
const undo = jest.fn();
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => toast,
    useToastWithUndo: () => undo,
}));

const mockBegin = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/lib/upload/upload-queue', () => ({ beginUpload: (...args: unknown[]) => mockBegin(...args) }));

import { announceSaved } from '@/lib/upload/any-size';
import { RequestTemplatesSection } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestTemplatesSection';
import {
    RequestFormTemplates,
    applyTemplateChanges,
    type TemplateChanges,
} from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormTemplates';
import { RequestTemplateList, type RequestTemplate } from '@/components/evidence-requests/RequestTemplateList';
import type { EvidenceRequestRow } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import en from '../../messages/en.json';

const m = en.requestTemplates;
const DOOR = '/api/t/acme/audits/evidence-requests/template-uploads';

/** A file one request cannot carry. */
function large(name: string): File {
    const file = new File(['x'], name);
    Object.defineProperty(file, 'size', { value: 26 * 1024 * 1024 });
    return file;
}

const TEMPLATES: RequestTemplate[] = [
    {
        id: 't-1',
        fileName: 'blank-leavers.xlsx',
        sizeBytes: 2048,
        safety: 'AVAILABLE',
        addedBy: { id: 'u-1', name: 'Paula Partner' },
        createdAt: '2026-12-17T09:00:00.000Z',
    },
    {
        id: 't-2',
        fileName: 'stock-count.xlsx',
        sizeBytes: 4096,
        safety: 'FLAGGED',
        addedBy: { id: 'u-1', name: 'Paula Partner' },
        createdAt: '2026-12-17T10:00:00.000Z',
    },
];

function row(edit: boolean, templates: RequestTemplate[] = TEMPLATES): EvidenceRequestRow {
    return {
        id: 'r-1',
        auditId: 'a-1',
        auditTitle: 'FY2026',
        number: 1,
        label: 'R-1',
        title: 'Leavers',
        description: null,
        control: null,
        checklistItem: null,
        dueDate: null,
        overdue: false,
        status: 'OPEN',
        requesters: [],
        requestees: [],
        evidence: [],
        templates,
        createdByUserId: 'u-1',
        createdAt: '2026-12-17T09:00:00.000Z',
        updatedAt: '2026-12-17T09:00:00.000Z',
        openedAt: null,
        submittedAt: null,
        submittedByUserId: null,
        responseNote: null,
        decidedAt: null,
        decidedByUserId: null,
        returnReason: null,
        cancelledAt: null,
        actions: { edit, link: false, transitions: [] },
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn(async () => ({ ok: true, status: 201, json: async () => ({}), clone() { return this; } })) as unknown as typeof fetch;
});
afterEach(cleanup);

describe('RequestTemplatesSection (the firm)', () => {
    it('lists each template with who attached it; links only a cleared file', () => {
        render(<RequestTemplatesSection tenantSlug="acme" request={row(false)} onReload={jest.fn()} />);
        const link = screen.getByRole('link', { name: 'blank-leavers.xlsx' });
        expect(link).toHaveAttribute('href', '/api/t/acme/audits/evidence-requests/r-1/templates/t-1/download');
        expect(screen.queryByRole('link', { name: 'stock-count.xlsx' })).toBeNull();
        expect(screen.getByText('stock-count.xlsx')).toBeInTheDocument();
        expect(screen.getAllByText(/Attached by Paula Partner/)).toHaveLength(2);
    });

    it('offers no Attach and no Remove to someone who may not edit the request', () => {
        render(<RequestTemplatesSection tenantSlug="acme" request={row(false)} onReload={jest.fn()} />);
        expect(document.getElementById('evidence-request-template-attach')).toBeNull();
        expect(document.getElementById('evidence-request-templates-remove-t-1')).toBeNull();
    });

    it('draws nothing for a reader when there are no templates', () => {
        const { container } = render(<RequestTemplatesSection tenantSlug="acme" request={row(false, [])} onReload={jest.fn()} />);
        expect(container).toBeEmptyDOMElement();
    });

    it('removes through the undo toast, hiding the row until it is decided', () => {
        render(<RequestTemplatesSection tenantSlug="acme" request={row(true)} onReload={jest.fn()} />);
        fireEvent.click(document.getElementById('evidence-request-templates-remove-t-1')!);
        expect(undo).toHaveBeenCalledTimes(1);
        expect(global.fetch).not.toHaveBeenCalled();
        expect(screen.queryByText('blank-leavers.xlsx')).toBeNull();
        act(() => undo.mock.calls[0][0].undoAction());
        expect(screen.getByText('blank-leavers.xlsx')).toBeInTheDocument();
    });

    it('attaches a file and reads the request again', async () => {
        const onReload = jest.fn();
        render(<RequestTemplatesSection tenantSlug="acme" request={row(true)} onReload={onReload} />);
        const input = document.getElementById('evidence-request-template-file') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [new File(['x'], 'workbook.xlsx')] } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-template-attach-submit')!);
        });
        expect(global.fetch).toHaveBeenCalledWith(
            '/api/t/acme/audits/evidence-requests/r-1/templates',
            expect.objectContaining({ method: 'POST' }),
        );
        await waitFor(() => expect(onReload).toHaveBeenCalled());
    });

    it('sends a file too large for one request in pieces, and reads the request again once it is saved', async () => {
        const onReload = jest.fn();
        render(<RequestTemplatesSection tenantSlug="acme" request={row(true)} onReload={onReload} />);
        expect(screen.getByText(m.fileHint)).toBeInTheDocument();
        const workbook = large('workbook.xlsx');
        fireEvent.change(document.getElementById('evidence-request-template-file')!, { target: { files: [workbook] } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-template-attach-submit')!);
        });
        expect(mockBegin).toHaveBeenCalledWith(DOOR, workbook, { purpose: 'REQUEST_TEMPLATE_FILE', targetId: 'r-1' });
        expect(global.fetch).not.toHaveBeenCalled();
        expect(document.getElementById('evidence-request-template-attach-submit')).toBeDisabled();
        announceSaved({ purpose: 'REQUEST_TEMPLATE_FILE', targetId: 'r-2', recordId: 't', kind: 'CREATED' });
        expect(onReload).not.toHaveBeenCalled();
        announceSaved({ purpose: 'REQUEST_TEMPLATE_FILE', targetId: 'r-1', recordId: 't', kind: 'CREATED' });
        expect(onReload).toHaveBeenCalledTimes(1);
    });

    it('says why the server refused a large file, and keeps it chosen', async () => {
        mockBegin.mockRejectedValueOnce(new Error('You already have three unfinished uploads.'));
        render(<RequestTemplatesSection tenantSlug="acme" request={row(true)} onReload={jest.fn()} />);
        fireEvent.change(document.getElementById('evidence-request-template-file')!, { target: { files: [large('workbook.xlsx')] } });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-template-attach-submit')!);
        });
        expect(toast.error).toHaveBeenCalledWith('You already have three unfinished uploads.');
        expect(document.getElementById('evidence-request-template-attach-submit')).toBeEnabled();
    });

    it('words a refused upload in place by its code', async () => {
        global.fetch = jest.fn(async () => {
            const res = { ok: false, status: 400, json: async () => ({ error: { message: 'FILE_TYPE_NOT_ALLOWED' } }), clone: () => res };
            return res;
        }) as unknown as typeof fetch;
        render(<RequestTemplatesSection tenantSlug="acme" request={row(true)} onReload={jest.fn()} />);
        fireEvent.change(document.getElementById('evidence-request-template-file')!, {
            target: { files: [new File(['x'], 'tool.exe')] },
        });
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-template-attach-submit')!);
        });
        expect(document.getElementById('evidence-request-template-refused')).toHaveTextContent(m.refused.WRONG_TYPE);
    });

    it('offers no Attach once the request holds ten', () => {
        const ten = Array.from({ length: 10 }, (_, i) => ({ ...TEMPLATES[0], id: `t-${i}`, fileName: `f${i}.xlsx` }));
        render(<RequestTemplatesSection tenantSlug="acme" request={row(true, ten)} onReload={jest.fn()} />);
        expect(document.getElementById('evidence-request-template-attach')).toBeNull();
        expect(document.getElementById('evidence-request-templates-full')).toHaveTextContent('at most 10');
    });
});

describe('RequestTemplateList (the client)', () => {
    it('shows the file alone, linked to the client’s own download route', () => {
        const clientTemplates = TEMPLATES.map(({ addedBy: _a, createdAt: _c, ...rest }) => rest);
        render(
            <RequestTemplateList
                idPrefix="client-request-templates"
                templates={clientTemplates}
                downloadHref={(x) => `/api/t/acme/client/requests/r-1/templates/${x.id}/download`}
            />,
        );
        expect(screen.getByRole('link', { name: 'blank-leavers.xlsx' })).toHaveAttribute(
            'href',
            '/api/t/acme/client/requests/r-1/templates/t-1/download',
        );
        expect(screen.queryByText(/Attached by/)).toBeNull();
        expect(screen.queryByRole('button')).toBeNull();
    });
});

describe('the form’s Files section', () => {
    function Harness({ initial, existing }: { initial: TemplateChanges; existing: RequestTemplate[] }) {
        const [changes, setChanges] = React.useState(initial);
        const [key, setKey] = React.useState(0);
        return (
            <>
                <RequestFormTemplates existing={existing} changes={changes} onChange={setChanges} pickerKey={key} onPicked={() => setKey((k) => k + 1)} />
                <output data-testid="changes">{JSON.stringify({ pending: changes.pending.map((f) => f.name), removing: changes.removing })}</output>
            </>
        );
    }

    it('holds chosen files, and marks a template for removal and keeps it again', () => {
        render(<Harness initial={{ pending: [], removing: [] }} existing={TEMPLATES} />);
        fireEvent.change(document.getElementById('evidence-request-form-template-file')!, {
            target: { files: [new File(['x'], 'new.xlsx')] },
        });
        fireEvent.click(document.getElementById('evidence-request-form-template-remove-t-1')!);
        expect(JSON.parse(screen.getByTestId('changes').textContent!)).toEqual({ pending: ['new.xlsx'], removing: ['t-1'] });
        expect(screen.getByText(m.willAttach)).toBeInTheDocument();
        expect(screen.getByText(m.willRemove)).toBeInTheDocument();
        fireEvent.click(document.getElementById('evidence-request-form-template-keep-t-1')!);
        expect(JSON.parse(screen.getByTestId('changes').textContent!)).toEqual({ pending: ['new.xlsx'], removing: [] });
        expect(global.fetch).not.toHaveBeenCalled();
    });

    it('removes, then uploads, and names what did not go through', async () => {
        const calls: string[] = [];
        global.fetch = jest.fn(async (url: string, init: RequestInit) => {
            calls.push(`${init.method} ${url}`);
            const bad = init.method === 'POST' && (init.body as FormData).get('file') instanceof File
                && ((init.body as FormData).get('file') as File).name === 'broken.xlsx';
            return { ok: !bad, status: bad ? 400 : 201 };
        }) as unknown as typeof fetch;
        const outcome = await applyTemplateChanges(
            (p) => `/api/t/acme${p}`,
            'r-1',
            { pending: [new File(['x'], 'good.xlsx'), new File(['y'], 'broken.xlsx')], removing: ['t-1'] },
            TEMPLATES,
        );
        expect(calls).toEqual([
            'DELETE /api/t/acme/audits/evidence-requests/r-1/templates/t-1',
            'POST /api/t/acme/audits/evidence-requests/r-1/templates',
            'POST /api/t/acme/audits/evidence-requests/r-1/templates',
        ]);
        expect(outcome).toEqual({ failed: ['broken.xlsx'], sending: false });
    });

    it('begins a large file and says it is still being sent; one the server refuses is named', async () => {
        const [workbook, refused] = [large('workbook.xlsx'), large('refused.xlsx')];
        mockBegin.mockImplementation(async (_door, file) => {
            if (file === refused) throw new Error('no');
        });
        const outcome = await applyTemplateChanges((p) => `/api/t/acme${p}`, 'r-1', { pending: [workbook, refused], removing: [] }, []);
        expect(outcome).toEqual({ failed: ['refused.xlsx'], sending: true });
        expect(mockBegin).toHaveBeenCalledWith(DOOR, workbook, { purpose: 'REQUEST_TEMPLATE_FILE', targetId: 'r-1' });
        expect(global.fetch).not.toHaveBeenCalled();
    });
});
