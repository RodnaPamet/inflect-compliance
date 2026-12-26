/**
 * The first steps on My Work and the sample project's notice (Islestone module
 * 8.2), in both languages, with axe:
 *
 *   1. the card shows the steps the server handed over and no other, each with a
 *      way to do it until it is done;
 *   2. an item waits for a project; closing hides the card for good and keeps it
 *      when the server refuses;
 *   3. the sample project is asked for in the reader's language, and only there
 *      where the server offers it; a live one is linked instead;
 *   4. the notice says that a project is a sample, and deletes it only when asked
 *      twice, by somebody who may.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const mockRouter = { push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => mockRouter,
    usePathname: () => '/t/acme/pm',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: async () => [] }));
const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({ ...jest.requireActual('@/lib/pm/data/api-client'), pmSend: (...args: unknown[]) => mockSend(...args) }));

import { FirstStepsCard } from '@/components/pm/first-steps/FirstStepsCard';
import { SampleProjectNotice } from '@/components/pm/projects/SampleProjectNotice';
import { ApiClientError } from '@/lib/api-client';
import { FIRST_STEPS, type FirstStepId, type FirstStepsData } from '@/lib/pm/first-steps/types';

const steps = (done: readonly FirstStepId[] = [], ids: readonly FirstStepId[] = FIRST_STEPS) => ids.map((id) => ({ id, done: done.includes(id) }));
const DATA: FirstStepsData = { steps: steps(), offerSample: true, sampleKeyPrefix: null };
const refused = (sentence: string) => new ApiClientError('Request failed with status 409', 'CONFLICT', 409, undefined, undefined, sentence);

function show(node: React.ReactNode) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <main>
                <h1>Islestone</h1>
                {node}
            </main>
            <Toaster />
        </SWRConfig>,
    );
}
const card = (data: Partial<FirstStepsData> = {}, props: Partial<React.ComponentProps<typeof FirstStepsCard>> = {}) => <FirstStepsCard data={{ ...DATA, ...data }} hasProject onNewItem={jest.fn()} {...props} />;

beforeEach(() => {
    mockLocale = 'en';
    mockSend.mockReset().mockResolvedValue({ closed: true });
    Object.values(mockRouter).forEach((fn) => fn.mockClear());
});

describe.each([
    ['en', 'First steps', '1 of 5', 'Create a project (done)', 'Members', 'Don’t show again: first steps', 'Add a sample project'],
    ['bg', 'Първи стъпки', '1 от 5', 'Създайте проект (готово)', 'Членове', 'Не показвай повече първите стъпки', 'Добавяне на примерен проект'],
] as const)('the card in %s', (locale, title, progress, doneStep, members, close, sample) => {
    it('says each step, counts the done ones and leads to the others', async () => {
        mockLocale = locale;
        const { container } = show(card({ steps: steps(['project']) }));
        expect(screen.getByRole('heading', { level: 2, name: title })).toBeInTheDocument();
        expect(screen.getByTestId('pm-first-steps-progress')).toHaveTextContent(progress);
        expect(screen.getAllByRole('listitem')).toHaveLength(5);
        const project = screen.getByTestId('pm-first-steps-step-project');
        expect(project).toHaveTextContent(doneStep);
        expect(within(project).queryByRole('button')).toBeNull();
        expect(screen.getByRole('link', { name: members })).toHaveAttribute('href', '/t/acme/admin/members');
        expect(screen.getByTestId('pm-first-steps-step-import-action')).toHaveAttribute('href', '/t/acme/admin/pm/import');
        expect(screen.getByTestId('pm-first-steps-step-view-action')).toHaveAttribute('href', '/t/acme/pm/work-items');
        expect(screen.getByRole('button', { name: close })).toBeEnabled();
        expect(screen.getByRole('button', { name: sample })).toBeEnabled();
        // Every word came from the catalogue.
        expect(container).not.toHaveTextContent(/firstSteps|steps\.|\{(done|total|name)\}/);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('asks for the sample project in the language it is read in, and opens it', async () => {
        mockLocale = locale;
        mockSend.mockResolvedValue({ id: 'p-1', keyPrefix: 'SAMPLE', name: 'Sample' });
        show(card());
        expect(mockSend).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: sample }));
        await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/t/acme/pm/projects/SAMPLE'));
        expect(mockSend.mock.calls).toEqual([['POST', '/api/t/acme/pm/sample-project', { language: locale }]]);
    });
});

describe('the card', () => {
    it('shows only the steps it was handed, and no sample to somebody who may not make one', () => {
        show(card({ steps: steps([], ['project', 'item', 'view']), offerSample: false }));
        expect(screen.getAllByRole('listitem').map((li) => li.dataset.testid)).toEqual(['pm-first-steps-step-project', 'pm-first-steps-step-item', 'pm-first-steps-step-view']);
        expect(screen.queryByText(/sample/i)).toBeNull();
    });

    it('opens the item dialog of My Work, once there is a project to put it in', () => {
        const onNewItem = jest.fn();
        const { unmount } = show(card({}, { hasProject: false, onNewItem }));
        expect(screen.getByTestId('pm-first-steps-step-item')).toHaveTextContent('It goes into a project, so create one first.');
        expect(screen.queryByRole('button', { name: 'New work item' })).toBeNull();
        unmount();
        show(card({}, { onNewItem }));
        fireEvent.click(screen.getByRole('button', { name: 'New work item' }));
        expect(onNewItem).toHaveBeenCalledTimes(1);
    });

    it('opens the one "new project" dialog', async () => {
        show(card());
        fireEvent.click(screen.getByRole('button', { name: 'New project' }));
        expect(await screen.findByRole('dialog', { name: 'New project' })).toBeInTheDocument();
    });

    it('goes for good when it is closed, and stays when that is refused', async () => {
        mockSend.mockRejectedValueOnce(refused('Not now.'));
        show(card());
        const close = screen.getByRole('button', { name: 'Don’t show again: first steps' });
        fireEvent.click(close);
        expect(await screen.findByText('Not now.')).toBeInTheDocument();
        await waitFor(() => expect(close).toBeEnabled());
        fireEvent.click(close);
        await waitFor(() => expect(screen.queryByTestId('pm-first-steps')).toBeNull());
        expect(mockSend.mock.calls.map((c) => [c[0], c[1]])).toEqual([['POST', '/api/t/acme/pm/first-steps/close'], ['POST', '/api/t/acme/pm/first-steps/close']]);
    });

    it('links the sample project that is there, and says why another is refused', async () => {
        const { unmount } = show(card({ sampleKeyPrefix: 'SAMPLE' }));
        expect(screen.getByRole('link', { name: 'Open the sample project' })).toHaveAttribute('href', '/t/acme/pm/projects/SAMPLE');
        expect(screen.queryByRole('button', { name: 'Add a sample project' })).toBeNull();
        unmount();
        mockSend.mockRejectedValue(refused('This workspace already has a sample project.'));
        show(card());
        fireEvent.click(screen.getByRole('button', { name: 'Add a sample project' }));
        expect(await screen.findByText('This workspace already has a sample project.')).toBeInTheDocument();
        expect(mockRouter.push).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.getByRole('button', { name: 'Add a sample project' })).toBeEnabled());
    });
});

describe.each([
    ['en', 'This is a sample project', 'Delete the sample project', 'Delete the sample project?', 'The sample project is deleted'],
    ['bg', 'Това е примерен проект', 'Изтриване на примерния проект', 'Да се изтрие ли примерният проект?', 'Примерният проект е изтрит'],
] as const)('the notice of a sample project in %s', (locale, title, action, question, deleted) => {
    it('says what the project is, and deletes it when asked twice', async () => {
        mockLocale = locale;
        const { container } = show(<SampleProjectNotice projectId="p-1" canDelete />);
        expect(screen.getByTestId('pm-sample-project-notice')).toHaveTextContent(title);
        expect(await axe(container)).toHaveNoViolations();
        fireEvent.click(screen.getByRole('button', { name: action }));
        const dialog = await screen.findByRole('dialog', { name: question });
        expect(mockSend).not.toHaveBeenCalled();
        expect(await axe(dialog)).toHaveNoViolations();
        fireEvent.click(within(dialog).getByRole('button', { name: action }));
        await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/t/acme/pm'));
        expect(mockSend.mock.calls.map((c) => [c[0], c[1]])).toEqual([['DELETE', '/api/t/acme/pm/projects/p-1']]);
        expect(await screen.findByText(deleted)).toBeInTheDocument();
    });
});

it('the notice offers no delete to somebody who may not, and stays where the delete is refused', async () => {
    const { unmount } = show(<SampleProjectNotice projectId="p-1" canDelete={false} />);
    expect(screen.queryByRole('button', { name: 'Delete the sample project' })).toBeNull();
    unmount();
    mockSend.mockRejectedValue(refused('Project not found'));
    show(<SampleProjectNotice projectId="p-1" canDelete />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete the sample project' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete the sample project' }));
    expect(await screen.findByText('Project not found')).toBeInTheDocument();
    expect(mockRouter.push).not.toHaveBeenCalled();
});
