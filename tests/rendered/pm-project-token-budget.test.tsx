/**
 * A PM project's monthly token budget for agents, on its page (Islestone module
 * 6.3f): the action, the month's figures beside the setting, what is sent, and
 * the server's refusal kept in the dialog. In both languages, with axe.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/pm/projects/SITE', useSearchParams: () => new URLSearchParams() };
});
const mockRead = jest.fn();
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: (url: string) => mockRead(url) }));
const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({ ...jest.requireActual('@/lib/pm/data/api-client'), pmSend: (...args: unknown[]) => mockSend(...args) }));

import { ProjectTokenBudget } from '@/components/pm/projects/ProjectTokenBudget';
import { ApiClientError } from '@/lib/api-client';

const PATH = '/api/t/acme/pm/projects/p-1/token-budget';

function open(action = 'Agent budget of Site') {
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <main>
                <ProjectTokenBudget projectId="p-1" projectName="Site" />
            </main>
        </SWRConfig>,
    );
    expect(mockRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: action }));
    return screen.findByRole('dialog', { name: action });
}

function type(dialog: HTMLElement, n: number) {
    const input = within(dialog).getByRole('spinbutton');
    fireEvent.change(input, { target: { value: String(n) } });
    fireEvent.blur(input);
}

beforeEach(() => {
    mockLocale = 'en';
    mockRead.mockReset().mockResolvedValue({ budget: 400_000, used: 84_210, held: 50_000 });
    mockSend.mockReset().mockResolvedValue({ budget: null });
});

it.each([
    ['en', 'Agent budget of Site', /^84,?210 tokens used this month \(UTC\) by agents working on this project\. Runs that are still open may use up to 50,?000 tokens more\.$/, /It counts for the project its work item was in when it started\./, /What an agent that runs elsewhere spends there is not known here/, 'Whether this project has a monthly token budget for agents', 'Save budget'],
    ['bg', 'Бюджет за агенти на Site', /^84\s?210 токена са използвани този месец \(UTC\) от агентите, работещи по този проект\. Незавършилите изпълнения могат да използват още до 50\s?000 токена\.$/, /То се брои към проекта, в който е бил работният елемент при започването му\./, /Какво изразходва агент, който работи другаде, тук не се знае/, 'Дали този проект има месечен бюджет от токени за агенти', 'Запазване на бюджета'],
] as const)('says what was used, what a run counts for and what is not counted, beside the setting, in %s', async (locale, title, used, counts, elsewhere, choice, save) => {
    mockLocale = locale;
    const dialog = await open(title);
    expect(await within(dialog).findByText(used)).toBeInTheDocument();
    expect(within(dialog).getByText(counts)).toBeInTheDocument();
    expect(within(dialog).getByText(elsewhere)).toBeInTheDocument();
    expect(within(dialog).getByRole('radiogroup', { name: choice })).toBeInTheDocument();
    // The stored budget, read after the dialog opened.
    expect(within(dialog).getByRole('spinbutton')).toHaveValue('400000');
    expect(within(dialog).getByRole('button', { name: save })).toBeDisabled();
    expect(dialog).not.toHaveTextContent(/modeLabel|register\.budget|\{ceiling/);
    expect(await axe(dialog)).toHaveNoViolations();
});

it('stores what was chosen, and closes', async () => {
    const dialog = await open();
    await within(dialog).findByRole('spinbutton');
    type(dialog, 600_000);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save budget' }));
    await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PUT', PATH, { budget: 600_000 }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
});

it('sends none as null, and nothing below one run', async () => {
    const dialog = await open();
    await within(dialog).findByRole('spinbutton');
    const save = within(dialog).getByRole('button', { name: 'Save budget' });
    type(dialog, 1);
    expect(within(dialog).getByTestId('pm-project-token-budget-below-one-run')).toHaveTextContent(/would refuse every run/);
    expect(save).toBeDisabled();
    type(dialog, 0);
    expect(within(dialog).getByText("A budget of 0 refuses every new run on this project's work items.")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'No budget' }));
    fireEvent.click(save);
    await waitFor(() => expect(mockSend).toHaveBeenCalledWith('PUT', PATH, { budget: null }));
});

it("keeps the dialog with the server's reason", async () => {
    mockSend.mockRejectedValue(new ApiClientError('Request failed with status 409', 'CONFLICT', 409, undefined, undefined, 'The project is archived.'));
    const dialog = await open();
    await within(dialog).findByRole('spinbutton');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'No budget' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save budget' }));
    expect(await within(dialog).findByText('The project is archived.')).toBeInTheDocument();
});

it('says so where the figures cannot be read, and saves nothing over them', async () => {
    mockRead.mockRejectedValue(new Error('down'));
    const dialog = await open();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('The budget of this project could not be loaded.');
    expect(within(dialog).queryByRole('radiogroup')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Save budget' })).toBeDisabled();
});
