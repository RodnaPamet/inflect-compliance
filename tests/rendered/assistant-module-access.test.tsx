/**
 * The assistant of a person who has it through a module alone (Islestone module
 * 6.4d), in English and Bulgarian over the real catalogues: what it says of
 * itself, what it offers to ask, which pages it links, what stands where there
 * is no model, and where a person is sent about a suggestion. Beside them, a
 * person who has it for the compliance product, for whom nothing moved.
 *
 * As in `pm-assistant.test.tsx`, `fetch` answers with a real stream and the
 * real hook reads it.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import React from 'react';
import { ReadableStream } from 'node:stream/web';

type Language = 'en' | 'bg';
let mockLocale: Language = 'en';
let mockPath = '/t/acme/pm/work-items';

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
    usePathname: () => mockPath,
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn() }),
}));

import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import { ASSISTANT_SENTENCE_CODES, type AssistantSentenceCode } from '@/app-layer/ai/assistant/sentences';
import type { AssistantStreamEvent } from '@/app-layer/ai/assistant/stream-events';
import { AssistantLauncher } from '@/components/assistant/AssistantLauncher';
import { AssistantOpenProvider } from '@/components/assistant/assistant-open-context';
import { AssistantPageContextProvider } from '@/components/assistant/assistant-page-context';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import type { AssistantAccess } from '@/lib/modules/assistant-access';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import { TenantProvider, type TenantContextValue } from '@/lib/tenant-context-provider';

const WORDS = { en, bg };
const says = () => WORDS[mockLocale].assistant;

const person = (role: 'READER' | 'EDITOR' | 'ADMIN', assistant: AssistantAccess): TenantContextValue => ({
    userId: 'user-1',
    tenantId: 'tenant-1',
    tenantSlug: 'acme',
    tenantName: 'Acme',
    role: role as TenantContextValue['role'],
    permissions: { canRead: true, canWrite: role !== 'READER', canAdmin: role === 'ADMIN', canAudit: false, canExport: false },
    appPermissions: withModuleRoles(getPermissionsForRole(role), { PM: 'MEMBER' }),
    modules: { processCanvas: false, pm: true },
    assistant,
});
/** An inflect Reader who is a Member of the module: asks, and proposes nothing. */
const ASKS = person('READER', { compliance: false, modules: ['PM'], proposes: false });
/** An Editor of a workspace that holds the module alone. */
const PROPOSES = person('EDITOR', { compliance: false, modules: ['PM'], proposes: true });
/** An administrator who has the compliance product. */
const BOTH = person('ADMIN', { compliance: true, modules: ['PM'], proposes: true });

async function open(who: TenantContextValue) {
    const view = render(
        <KeyboardShortcutProvider>
            <AssistantOpenProvider>
                <TenantProvider value={who}>
                    <AssistantPageContextProvider>
                        <AssistantLauncher />
                    </AssistantPageContextProvider>
                </TenantProvider>
            </AssistantOpenProvider>
        </KeyboardShortcutProvider>,
    );
    fireEvent.click(screen.getByTestId('assistant-launcher'));
    return { ...view, sheet: await screen.findByRole('dialog') };
}

async function ask(who: TenantContextValue, ...events: AssistantStreamEvent[]) {
    global.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        body: new ReadableStream({
            start(controller) {
                for (const e of [...events, { type: 'done', truncatedAny: false }]) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`));
                controller.close();
            },
        }),
    })) as unknown as typeof fetch;
    const view = await open(who);
    const box = screen.getByTestId<HTMLTextAreaElement>('assistant-input');
    fireEvent.change(box, { target: { value: 'q' } });
    fireEvent.submit(box.closest('form')!);
    await waitFor(() => expect(box).toBeEnabled());
    return view;
}
const refused = (code: AssistantSentenceCode): AssistantStreamEvent => ({ type: 'refusal', reason: 'as the server says it', sentence: { code } });
/** Every link but the window's own, to the person's page. */
const links = () => screen.queryAllByRole('link').filter((a) => a.dataset.testid !== 'assistant-mine').map((a) => a.getAttribute('href'));

describe.each(['en', 'bg'] as const)('in %s', (language) => {
    beforeEach(() => {
        mockLocale = language;
        mockPath = '/t/acme/pm/work-items';
    });

    it('says no more of itself than it will do for the person', async () => {
        const answersOnly = await open(ASKS);
        expect(answersOnly.sheet).toHaveTextContent(says().descriptionAnswersOnly);
        expect(answersOnly.sheet).toHaveTextContent(says().emptyDescriptionAnswersOnly.replace('{modules}', 'Islestone'));
        expect(await axe(answersOnly.baseElement)).toHaveNoViolations();
        answersOnly.unmount();

        const proposing = await open(PROPOSES);
        expect(proposing.sheet).toHaveTextContent(says().description);
        expect(proposing.sheet).toHaveTextContent(says().emptyDescriptionModule.replace('{modules}', 'Islestone'));
        proposing.unmount();

        const { sheet } = await open(BOTH);
        expect(sheet).toHaveTextContent(says().description);
        expect(sheet).toHaveTextContent(says().emptyDescription);
    });

    it('offers no question about the compliance records, whatever keys the person holds', async () => {
        mockPath = '/t/acme/tasks';
        const { unmount } = await open(ASKS);
        // A Reader holds `controls.view`, `risks.view` and `evidence.view`.
        expect(ASKS.appPermissions.controls.view).toBe(true);
        expect(screen.queryByTestId('assistant-starters')).toBeNull();
        unmount();
        await open(BOTH);
        expect(screen.getByTestId('assistant-starters')).toHaveTextContent(says().starters.highestRisks);
    });

    it('where there is no model, says so and shows where the work is', async () => {
        const { baseElement } = await ask(ASKS, {
            type: 'answer',
            text: 'No AI model is available in this workspace, so the assistant cannot answer questions here. You can look for yourself: /pm/work-items, /pm/projects.',
            sentence: { code: 'NO_MODEL', values: { pages: 2 } },
            pages: ['/pm/projects', '/pm/work-items'],
        });
        const answer = screen.getByTestId('assistant-answer');
        expect(answer).toHaveTextContent(says().sentence.NO_MODEL.split('{')[0]!);
        expect(answer).not.toHaveTextContent('{');
        expect(links()).toEqual(['/t/acme/pm/projects', '/t/acme/pm/work-items']);
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it('makes no link of a page of the product an answer only quotes', async () => {
        const quoted: AssistantStreamEvent = { type: 'answer', text: 'ENG-1 "Broken link on /controls" is late. See /pm/work-items.', pages: ['/pm/work-items'] };
        const { unmount } = await ask(ASKS, quoted);
        expect(links()).toEqual(['/t/acme/pm/work-items']);
        unmount();
        await ask(BOTH, quoted);
        expect(links()).toEqual(['/t/acme/controls', '/t/acme/pm/work-items']);
    });

    it.each(['GUARD', 'NOT_COMPLETED', 'SHUTDOWN'] as const)('after %s, sends a person about a suggestion where they can go', async (code) => {
        // The words between the braces of the sentence's own `select`.
        const variant = (name: 'open' | 'ask') => new RegExp(`${name} \\{([^}]+)\\}`).exec(says().sentence[code])![1]!.trim();
        const { unmount } = await ask(BOTH, refused(code));
        expect(screen.getByTestId('assistant-refusal')).toHaveTextContent(variant('open'));
        unmount();

        const second = await ask(PROPOSES, refused(code));
        expect(screen.getByTestId('assistant-refusal')).toHaveTextContent(variant('ask'));
        second.unmount();

        // Who proposes nothing has nothing to look for.
        await ask(ASKS, refused(code));
        const shown = screen.getByTestId('assistant-refusal');
        expect(shown).not.toHaveTextContent(variant('open'));
        expect(shown).not.toHaveTextContent(variant('ask'));
        expect(shown).not.toHaveTextContent('{');
    });

    it('words the counts a workspace without a model answers with', async () => {
        const values = { high: 2, total: 7, count: 3, pending: 1, overdue: 0, controls: 4, risks: 7, findings: 3, tasks: 5, evidence: 6 };
        for (const code of ASSISTANT_SENTENCE_CODES.filter((c) => c.startsWith('COUNT'))) {
            const { unmount } = await ask(BOTH, { type: 'answer', text: 'as the server says it', sentence: { code, values } });
            const answer = screen.getByTestId('assistant-answer');
            expect(answer).toHaveTextContent(says().sentence[code].split('{')[0]!);
            expect(answer).not.toHaveTextContent(/[{}]|as the server says it/);
            unmount();
        }
    });
});
