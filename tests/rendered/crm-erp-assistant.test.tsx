/**
 * What CRM and ERP add to the assistant's sheet (#6958): the customers an answer
 * names, as the reader may see them now, and which book a bank page is of. In
 * English and Bulgarian over the real catalogues.
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import React from 'react';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
    usePathname: () => '/t/acme/crm',
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
}));

import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import { useAssistantBook } from '@/app/t/[tenantSlug]/(app)/erp/bank/use-assistant-book';
import { AssistantPageContextProvider, useAssistantPageContext } from '@/components/assistant/assistant-page-context';
import type { LinkedRecord } from '@/components/assistant/answer-links';
import { AnswerRecords } from '@/components/crm/assistant/AnswerRecords';
import { getPermissionsForRole } from '@/lib/permissions';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';

const TENANT = {
    userId: 'user-1',
    tenantId: 'tenant-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    role: 'EDITOR',
    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: false },
    appPermissions: getPermissionsForRole('EDITOR'),
    modules: { processCanvas: false, crm: true },
    assistant: { compliance: true, modules: ['CRM'], proposes: true },
} as unknown as TenantContextValue;

const id = (letter: string): string => `c${letter.repeat(24)}`;
const link = (letter: string): LinkedRecord => ({ kind: 'account', id: id(letter), ref: id(letter), href: `/t/acme/crm/accounts/${id(letter)}` }) as LinkedRecord;
const asked: string[] = [];
let answer: { status: number; body: unknown };

beforeEach(() => {
    asked.length = 0;
    global.fetch = jest.fn(async (url: string) => {
        asked.push(String(url));
        return { ok: answer.status === 200, status: answer.status, json: async () => answer.body } as Response;
    }) as never;
});

const show = (ui: React.ReactElement) =>
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TenantProvider value={TENANT}>{ui}</TenantProvider>
        </SWRConfig>,
    );

describe.each(['en', 'bg'] as const)('the customers an answer names, in %s', (locale) => {
    const said = { en, bg }[locale].modules.crm.assistant.records;
    beforeEach(() => {
        mockLocale = locale;
    });

    it('are read again as the reader: a link with the name, and no more of one they may not see', async () => {
        answer = { status: 200, body: { items: [{ id: id('b'), name: 'Морски врати' }] } };
        const { container } = show(<AnswerRecords records={[link('a'), link('b')]} onFollow={() => {}} />);
        const list = screen.getByRole('list', { name: said.accounts });
        expect(within(list).getAllByText(said.loading)).toHaveLength(2);
        const customer = await within(list).findByRole('link', { name: 'Морски врати' });
        expect(customer).toHaveAttribute('href', `/t/acme/crm/accounts/${id('b')}`);
        expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([said.cannotOpen, 'Морски врати']);
        expect(asked).toEqual([`/api/t/acme/crm/accounts?limit=100&ids=${id('a')},${id('b')}`]);
        expect(container.textContent).not.toContain(id('a'));
        expect(await axe(container)).toHaveNoViolations();
    });

    it('show a contact’s telephone number and e-mail address, read by the browser as the reader', async () => {
        const person = (letter: string) => ({ ...link(letter), kind: 'person', href: `/t/acme/crm/people/${id(letter)}` });
        answer = {
            status: 200,
            body: { items: [{ id: id('a'), fullName: 'Мария Петрова', phoneNumber: '+359 88 734 55 21', emailAddress: 'maria@example.test' }, { id: id('b'), fullName: 'Ivan Ivanov', phoneNumber: null, emailAddress: null }] },
        };
        const { container } = show(<AnswerRecords records={[person('a'), person('b'), person('c')]} onFollow={() => {}} />);
        const list = screen.getByRole('list', { name: said.people });
        expect(await within(list).findByRole('link', { name: 'Мария Петрова' })).toHaveAttribute('href', `/t/acme/crm/people/${id('a')}`);
        expect(within(list).getByRole('link', { name: '+359 88 734 55 21' })).toHaveAttribute('href', 'tel:+359887345521');
        expect(within(list).getByRole('link', { name: 'maria@example.test' })).toHaveAttribute('href', 'mailto:maria@example.test');
        const [, ivan, gone] = within(list).getAllByRole('listitem');
        expect(ivan).toHaveTextContent(`Ivan Ivanov${said.noDetails}`);
        expect(gone!.textContent).toBe(said.cannotOpenPerson);
        expect(asked).toEqual([`/api/t/acme/crm/people?limit=100&ids=${id('a')},${id('b')},${id('c')}`]);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('write a contact’s address into the mail link whole, so nothing in it can add to the message', async () => {
        const address = '"a@b"+x?cc=c&d@example.test';
        answer = { status: 200, body: { items: [{ id: id('a'), fullName: 'Ivan Ivanov', phoneNumber: null, emailAddress: address }] } };
        show(<AnswerRecords records={[{ ...link('a'), kind: 'person', href: `/t/acme/crm/people/${id('a')}` }]} onFollow={() => {}} />);
        const mail = await screen.findByRole('link', { name: address });
        expect(mail).toHaveAttribute('href', 'mailto:%22a%40b%22%2Bx%3Fcc%3Dc%26d@example.test');
    });

    it('that cannot be read say so, and an answer that names none draws and reads nothing', async () => {
        answer = { status: 500, body: {} };
        const { unmount } = show(<AnswerRecords records={[link('a')]} onFollow={() => {}} />);
        expect(await screen.findByText(said.failed)).toBeInTheDocument();
        unmount();
        asked.length = 0;
        show(<AnswerRecords records={[]} onFollow={() => {}} />);
        expect(screen.queryByTestId('crm-answer-records')).toBeNull();
        expect(asked).toEqual([]);
    });
});

describe('the book a bank page is of', () => {
    function Page(props: { book: string | null; account?: string | null; transaction?: string | null }) {
        useAssistantBook(props.book, props.account, props.transaction);
        return null;
    }
    const Told = () => <output>{JSON.stringify(useAssistantPageContext()?.filters ?? null)}</output>;
    const page = (children: React.ReactNode) => (
        <AssistantPageContextProvider>
            {children}
            <Told />
        </AssistantPageContextProvider>
    );

    const address = (query: string) => window.history.replaceState(window.history.state, '', `/t/acme/erp/bank/transactions${query}`);
    const told = () => JSON.parse(screen.getByRole('status').textContent!) as Record<string, string> | null;
    afterEach(() => address(''));

    it('is told with the account and the transaction on it, follows a change, and goes with the page', async () => {
        const { rerender } = render(page(<Page book="b1" />));
        await waitFor(() => expect(told()).toEqual({ book: 'b1' }));
        rerender(page(<Page book="b2" account="acc" transaction="tx" />));
        await waitFor(() => expect(told()).toEqual({ book: 'b2', account: 'acc', transaction: 'tx' }));
        rerender(page(<Page book={null} />));
        await waitFor(() => expect(told()).toBeNull());
        rerender(page(<Page book="b2" />));
        await waitFor(() => expect(told()).toEqual({ book: 'b2' }));
        rerender(page(null));
        await waitFor(() => expect(told()).toBeNull());
    });

    it('stands beside the filters of the address, and over what the page does not show', async () => {
        address('?state=ALL&q=Морски&account=of-another-book');
        render(page(<Page book="b1" account={null} transaction={null} />));
        await waitFor(() => expect(told()).toEqual({ book: 'b1', state: 'ALL', q: 'not-shown' }));
    });

    it('any page: a filter written into the address without the router is the one that is told', async () => {
        address('?stage=s1');
        const { rerender } = render(page(null));
        expect(told()).toEqual({ stage: 's1' });
        address('?stage=s2&owner=o1');
        rerender(page(<span />));
        expect(told()).toEqual({ stage: 's2', owner: 'o1' });
        address('');
        rerender(page(null));
        expect(told()).toBeNull();
    });
});
