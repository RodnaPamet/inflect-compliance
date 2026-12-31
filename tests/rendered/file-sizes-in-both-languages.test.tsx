/**
 * A stored file's size reads in GB or TB with one decimal, written the
 * reader's way, wherever evidence and evidence-request files are listed.
 * The request lists stopped at MB, and the evidence sheet wrote a full stop
 * in Bulgarian.
 */
import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';

let mockLocale = 'en';
jest.mock('next-intl', () => ({ ...jest.requireActual('../../__mocks__/next-intl'), useLocale: () => mockLocale }));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/evidence',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const swrAnswer = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (key: string | null) => ({ data: swrAnswer(key), isLoading: false, error: undefined, mutate: jest.fn() }),
}));
jest.mock('@/components/ui/copy-text', () => ({ CopyText: ({ children }: { children?: React.ReactNode }) => <span>{children}</span> }));

import { EvidenceDetailSheet } from '@/app/t/[tenantSlug]/(app)/evidence/EvidenceDetailSheet';
import { RequestFormTemplates } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormTemplates';
import { RequestItemList } from '@/components/evidence-requests/RequestItemList';
import { RequestTemplateList } from '@/components/evidence-requests/RequestTemplateList';
import { EvidenceAddForm } from '@/components/EvidenceAddForm';

const THREE_GB = 3_000_000_000;
const FIVE_TB = 5 * 1024 ** 4;

const template = (sizeBytes: number) => ({ id: 't-1', fileName: 'ledger.zip', sizeBytes, safety: 'AVAILABLE' as const });

const SURFACES: Record<string, (sizeBytes: number) => React.ReactElement> = {
    "a request's items": (sizeBytes) => (
        <RequestItemList
            items={[{
                id: 'i-1', kind: 'FILE', title: 'Ledger', url: null, fileName: 'ledger.zip', sizeBytes, safety: 'AVAILABLE',
                addedBy: { id: 'u-1', name: 'Ana' }, createdAt: '2026-12-26T09:00:00.000Z', accepted: false,
            }]}
            downloadHref={() => '/x'}
            idPrefix="x"
        />
    ),
    "a request's template files": (sizeBytes) => (
        <RequestTemplateList templates={[template(sizeBytes)]} downloadHref={() => '/x'} idPrefix="x" />
    ),
    'the request form': (sizeBytes) => (
        <RequestFormTemplates
            existing={[template(sizeBytes)]}
            changes={{ pending: [], removing: [] }}
            onChange={jest.fn()}
            pickerKey={0}
            onPicked={jest.fn()}
        />
    ),
    'a file chosen for upload': (sizeBytes) => {
        const file = new File(['x'], 'ledger.zip');
        Object.defineProperty(file, 'size', { value: sizeBytes });
        return (
            <EvidenceAddForm
                ids={{ trigger: 'a', form: 'b', title: 'c', file: 'd', url: 'e', note: 'f', error: 'g', submit: 'h' }}
                canWrite show onToggleShow={jest.fn()} file={file} onFileChange={jest.fn()} fileInputRef={{ current: null }}
                title="" onTitleChange={jest.fn()} url="" onUrlChange={jest.fn()} onSubmit={jest.fn()}
                error="" uploading={false} saving={false}
            />
        );
    },
};

afterEach(cleanup);

describe.each(Object.entries(SURFACES))('%s', (_name, surface) => {
    it.each([
        ['en', THREE_GB, '2.8 GB'],
        ['bg', THREE_GB, '2,8 GB'],
        ['en', FIVE_TB, '5.0 TB'],
        ['bg', FIVE_TB, '5,0 TB'],
    ])('in %s, %d bytes read %s', (locale, sizeBytes, said) => {
        mockLocale = locale;
        const { container } = render(surface(sizeBytes));
        expect(container).toHaveTextContent(said);
    });
});

describe('the evidence sheet', () => {
    it.each([
        ['en', '2.8 GB', '5.0 TB'],
        ['bg', '2,8 GB', '5,0 TB'],
    ])('in %s says the file’s size and an earlier version’s', (locale, now, before) => {
        mockLocale = locale;
        const file = { id: 'fr-2', originalName: 'ledger.zip', mimeType: 'application/zip', sha256: 'a'.repeat(64) };
        swrAnswer.mockImplementation((key: string | null) =>
            key?.includes('file-versions')
                ? {
                      fileVersion: 2,
                      versions: [
                          { ...file, version: 2, sizeBytes: THREE_GB, createdAt: '2026-12-26T09:00:00.000Z', isCurrent: true },
                          { ...file, id: 'fr-1', version: 1, sizeBytes: FIVE_TB, createdAt: '2026-12-25T09:00:00.000Z', isCurrent: false },
                      ],
                  }
                : key
                    ? {
                          id: 'ev-1', title: 'Ledger', type: 'FILE', status: 'DRAFT', content: null, fileName: 'ledger.zip',
                          fileSize: THREE_GB, fileRecordId: 'fr-2', evidenceControlLinks: [], reviews: [],
                          fileRecord: { ...file, sizeBytes: THREE_GB, scanStatus: 'CLEAN', retentionUntil: null },
                      }
                    : undefined,
        );
        render(
            <EvidenceDetailSheet open setOpen={jest.fn()} evidenceId="ev-1" tenantSlug="acme" canWrite canAdmin onEdit={jest.fn()} onReview={jest.fn()} />,
        );
        expect(screen.getByTestId('evidence-sheet-file-meta')).toHaveTextContent(now);
        expect(screen.getByTestId('evidence-file-versions')).toHaveTextContent(before);
    });
});
