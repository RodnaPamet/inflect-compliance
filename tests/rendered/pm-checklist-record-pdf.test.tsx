/**
 * The filed PDF on a completed checklist record's page (Islestone module A32f;
 * Islestone's `RecordPdf`, sub-phase 4.5c, same licensor, its owner decision 474):
 *
 *   1. until it is filed the page says it is being prepared, and once no more
 *      attempt is made that there is none;
 *   2. filed, it is the attachment's row, downloaded at the record's address,
 *      named as the module's own file, and nobody is offered its removal;
 *   3. the same words in Bulgarian.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';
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

import { RecordPdf } from '@/components/pm/checklists/record/RecordPdf';
import type { RecordPdfData } from '@/lib/pm/checklists/record-types';
import type { AttachmentData } from '@/lib/pm/files/attachments';

const FILED: AttachmentData = {
    id: 'att-1',
    fileName: 'Doors – 2027-01-31.pdf',
    byteCount: 20480,
    state: 'available',
    preview: 'pdf',
    thumbnail: false,
    imageWidth: null,
    imageHeight: null,
    createdAt: '2027-01-31T10:00:00.000Z',
    createdBy: { id: '', name: null },
    removable: false,
    allowed: false,
    allowable: false,
    recheckable: false,
    generated: true,
};

function show(pdf: RecordPdfData) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <RecordPdf recordId="rec-1" pdf={pdf} onChanged={jest.fn()} />
        </SWRConfig>,
    );
}

afterEach(() => {
    mockLocale = 'en';
});

describe("a completed checklist record's filed PDF", () => {
    it('says that it is being prepared, and that there is none once no attempt is left', () => {
        const { unmount } = show({ attachment: null, preparing: true });
        expect(screen.getByRole('status')).toHaveTextContent('The PDF is being prepared.');
        unmount();
        show({ attachment: null, preparing: false });
        expect(screen.getByRole('status')).toHaveTextContent('No PDF was filed for this checklist record.');
    });

    it("is downloaded at the record's address, named as the module's file, and never offered for removal", async () => {
        const { container } = show({ attachment: FILED, preparing: false });
        const section = screen.getByTestId('record-filed-pdf');
        expect(within(section).getByRole('heading', { name: 'Filed PDF' })).toBeInTheDocument();
        expect(section).toHaveTextContent('Filed automatically');
        const addresses = [...section.querySelectorAll('a[href]')].map((a) => a.getAttribute('href'));
        expect(addresses).toContain('/api/t/acme/pm/checklist-records/rec-1/files/att-1?as=download');
        expect(within(section).queryByRole('button', { name: /remove/i })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('reads the same in Bulgarian', () => {
        mockLocale = 'bg';
        show({ attachment: null, preparing: true });
        expect(screen.getByRole('heading', { name: 'Приложен PDF' })).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('PDF файлът се подготвя.');
    });
});
