/**
 * The evidence forms with a file too large for one request: each hands it to
 * the uploads panel with what the person wrote beside it, none sends it as one
 * request, and none refuses it for its size.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

import { UploadEvidenceModal } from '@/app/t/[tenantSlug]/(app)/evidence/UploadEvidenceModal';
import { EditEvidenceModal } from '@/app/t/[tenantSlug]/(app)/evidence/EditEvidenceModal';
import { EvidenceUploadSection } from '@/components/evidence/EvidenceUploadSection';
import { announceSaved } from '@/lib/upload/any-size';
import { bigFile, MB, UPLOADS } from '../helpers/uploads-server';

const sendInPieces = jest.fn();
jest.mock('@/lib/upload/any-size', () => ({
    ...jest.requireActual('@/lib/upload/any-size'),
    sendInPieces: (...args: unknown[]) => sendInPieces(...args),
}));
const oneRequest = jest.fn();
jest.mock('@/lib/upload/upload-with-progress', () => ({
    ...jest.requireActual('@/lib/upload/upload-with-progress'),
    uploadWithProgress: (...args: unknown[]) => oneRequest(...args),
}));
jest.mock('@/lib/tenant-context-provider', () => ({ useTenantApiUrl: () => (path: string) => `/api/t/acme${path}` }));
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), back: jest.fn(), refresh: jest.fn() }),
    usePathname: () => '/t/acme/evidence',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/components/ui/user-combobox', () => ({ UserCombobox: () => null }));

const fetchMock = jest.fn();
const apiUrl = (path: string) => `/api/t/acme${path}`;
const pick = (id: string, file: File) => act(async () => {
    fireEvent.change(document.getElementById(id)!, { target: { files: [file] } });
});
const type = (id: string, value: string) => fireEvent.change(document.getElementById(id)!, { target: { value } });
const writes = () => fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');

beforeEach(() => {
    sendInPieces.mockReset().mockResolvedValue(undefined);
    oneRequest.mockReset().mockResolvedValue({ id: 'ev-1' });
    fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => [], text: async () => '[]', headers: new Headers() });
    global.fetch = fetchMock as unknown as typeof fetch;
});

describe('Upload evidence', () => {
    async function openModal() {
        const setOpen = jest.fn();
        render(
            <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
                <UploadEvidenceModal open setOpen={setOpen} tenantSlug="acme" apiUrl={apiUrl} controls={[]} canEditControlLinks />
            </SWRConfig>,
        );
        await waitFor(() => expect(document.getElementById('file-input')).not.toBeNull());
        return setOpen;
    }
    const submit = () => act(async () => { fireEvent.submit(document.getElementById('upload-form')!); });

    it('hands the file over with its title, category, description and folder, and closes', async () => {
        const setOpen = await openModal();
        const file = bigFile('scan.csv', 3000 * MB);
        await pick('file-input', file);
        type('upload-title-input', 'Site scan');
        type('upload-evidence-description-input', 'All floors');
        type('upload-evidence-folder-input', 'Scans');
        await submit();
        expect(sendInPieces).toHaveBeenCalledWith(UPLOADS, file, {
            purpose: 'EVIDENCE_FILE',
            details: { title: 'Site scan', description: 'All floors', folder: 'Scans' },
        });
        expect(oneRequest).not.toHaveBeenCalled();
        await waitFor(() => expect(setOpen).toHaveBeenCalledWith(false));
    });

    it('stays open and says why when the server refuses the start', async () => {
        const setOpen = await openModal();
        sendInPieces.mockRejectedValue(new Error('You already have 3 unfinished uploads.'));
        await pick('file-input', bigFile());
        await submit();
        expect(await screen.findByTestId('upload-evidence-error')).toHaveTextContent('You already have 3 unfinished uploads.');
        expect(setOpen).not.toHaveBeenCalledWith(false);
    });

    it('sends a file one request can carry the way it always did', async () => {
        await openModal();
        await pick('file-input', bigFile('small.csv', 25 * MB));
        await submit();
        expect(oneRequest).toHaveBeenCalledWith('/api/t/acme/evidence/uploads', expect.any(FormData), expect.anything());
        expect(sendInPieces).not.toHaveBeenCalled();
    });
});

describe('Replace file', () => {
    const open = () => {
        const setOpen = jest.fn();
        render(
            <EditEvidenceModal
                open setOpen={setOpen} tenantSlug="acme" controls={[]} canEditControlLinks
                initial={{ id: 'ev-1', title: 'Q1', content: null, ownerUserId: null, controlLinks: [], category: null, folder: null, tags: [], retentionUntil: null, type: 'FILE', fileRecordId: 'fr-1' }}
            />,
        );
        return setOpen;
    };

    it('hands the new file over for this record and closes', async () => {
        const setOpen = open();
        const file = bigFile();
        await pick('edit-evidence-replace-input', file);
        expect(sendInPieces).toHaveBeenCalledWith(UPLOADS, file, { purpose: 'EVIDENCE_REPLACEMENT', targetId: 'ev-1' });
        expect(writes()).toEqual([]);
        expect(setOpen).toHaveBeenCalledWith(false);
    });

    it('keeps other edits and says the file is on its way, not replaced', async () => {
        const setOpen = open();
        type('edit-evidence-title-input', 'Q1 final');
        await pick('edit-evidence-replace-input', bigFile());
        expect(document.getElementById('edit-evidence-replaced')).toHaveTextContent('The new file is on its way');
        expect(setOpen).not.toHaveBeenCalledWith(false);
    });

    it('shows the reason a start was refused', async () => {
        open();
        sendInPieces.mockRejectedValue(new Error('Archived evidence cannot be replaced.'));
        await pick('edit-evidence-replace-input', bigFile());
        expect(await screen.findByRole('alert')).toHaveTextContent('Archived evidence cannot be replaced.');
    });
});

describe('an Evidence section', () => {
    const mount = (linkField: 'controlId' | 'riskId', onUploaded = jest.fn()) => {
        render(<EvidenceUploadSection tenantSlug="acme" linkField={linkField} linkId="x1" canWrite listEndpoint="/x/evidence" onUploaded={onUploaded} />);
        return onUploaded;
    };
    const drop = (file: File) => act(async () => {
        fireEvent.drop(screen.getByTestId('evidence-upload-dropzone'), {
            dataTransfer: { files: [file], types: ['Files'], items: [{ kind: 'file', type: file.type, getAsFile: () => file }] },
        });
    });

    it.each([
        ['controlId' as const, { purpose: 'CONTROL_EVIDENCE', targetId: 'x1' }],
        ['riskId' as const, { purpose: 'EVIDENCE_FILE', details: { riskId: 'x1' } }],
    ])('hands a file for %s over and says where it went', async (field, what) => {
        mount(field);
        const file = bigFile();
        await drop(file);
        expect(sendInPieces).toHaveBeenCalledWith(UPLOADS, file, what);
        expect(oneRequest).not.toHaveBeenCalled();
        expect(await screen.findByText('Sending. See Uploads.')).toBeInTheDocument();
    });

    it('reads its list again once a large file has been saved', async () => {
        const onUploaded = mount('controlId');
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        await act(async () => announceSaved({ purpose: 'CONTROL_EVIDENCE', targetId: 'x1', recordId: 'ev-9', kind: 'CREATED' }));
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(onUploaded).toHaveBeenCalled();
    });

    it('promises no size', () => {
        mount('controlId');
        expect(screen.getByText(/Any size/)).toBeInTheDocument();
        expect(screen.queryByText(/25 MB/)).toBeNull();
    });
});
