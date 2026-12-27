/** @jest-environment jsdom */
/**
 * The provider that gives client components their texts (#6877): the catalogue
 * comes as a chunk of its own, so what is under test is the wait for it, the
 * language that is asked for, and a chunk that did not arrive.
 */
import { act, render, screen } from '@testing-library/react';
import { Suspense, type ReactNode } from 'react';

import { MessagesProvider } from '@/components/layout/MessagesProvider';
import type { Messages } from '@/lib/i18n/pick-messages';

const NOW = new Date('2026-12-27T19:00:00.000Z');

/** next-intl's own provider, saying what it was handed. */
jest.mock('next-intl', () => ({
    NextIntlClientProvider: (props: { locale: string; timeZone: string; now: Date; messages: typeof import('../../messages/en.json'); children: ReactNode }) => (
        <div>
            <p>
                {props.messages.common.language} | {props.locale} | {props.timeZone} | {props.now.toISOString()}
            </p>
            {props.children}
        </div>
    ),
}));

/** The Bulgarian texts do not arrive the first time, as when the connection drops. */
const mockBulgarian = { asked: 0 };
jest.mock('../../messages/bg.json', () => {
    mockBulgarian.asked += 1;
    if (mockBulgarian.asked === 1) throw new Error('Loading chunk 1234 failed');
    return { __esModule: true, default: jest.requireActual('../../messages/bg.json') };
});

const tree = (locale: 'en' | 'bg', texts?: Messages) => (
    <Suspense fallback={<p>waiting</p>}>
        <MessagesProvider locale={locale} timeZone="Europe/Sofia" now={NOW} texts={texts}>
            <p>the page</p>
        </MessagesProvider>
    </Suspense>
);

describe('MessagesProvider', () => {
    it('hands on the few texts a public page was sent, at once, and loads no others', () => {
        render(tree('bg', { common: { language: 'Език на страницата' } }));
        expect(screen.getByText(`Език на страницата | bg | Europe/Sofia | ${NOW.toISOString()}`)).toBeInTheDocument();
        expect(mockBulgarian.asked).toBe(0);
    });

    it('waits for the texts, then hands them on with the language, the time zone and the time', async () => {
        await act(async () => {
            render(tree('en'));
        });
        expect(screen.getByText(`Language | en | Europe/Sofia | ${NOW.toISOString()}`)).toBeInTheDocument();
        expect(screen.getByText('the page')).toBeInTheDocument();
    });

    it('changes the language, and asks again for texts that did not arrive', async () => {
        const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        let view!: ReturnType<typeof render>;
        await act(async () => {
            view = render(tree('en'));
        });
        await act(async () => {
            view.rerender(tree('bg'));
        });
        // React renders once more before it gives an error to the boundary, and that
        // render asks for the texts again, because a failed answer is not kept.
        expect(screen.getByText(`Език | bg | Europe/Sofia | ${NOW.toISOString()}`)).toBeInTheDocument();
        expect(mockBulgarian.asked).toBe(2);
        quiet.mockRestore();
    });
});
