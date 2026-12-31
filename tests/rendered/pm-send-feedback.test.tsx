/**
 * "Send feedback" (Islestone module 9.1), rendered in both languages: it says what is sent,
 * and what it opens is the deployment's address to the letter, with nothing of the page, the
 * workspace or the person in it and no page named as the one it came from.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm',
    useSearchParams: () => new URLSearchParams(),
}));

import { SendFeedback } from '@/components/pm/feedback/SendFeedback';

const FORM = 'https://feedback.example.com/pm-forms/abc123';
const SAYS = {
    en: { button: 'Send feedback', link: /^Open the form/, words: 'only what you write', never: ['your name', 'your email', 'your workspace', 'the page you are on'] },
    bg: { button: 'Изпращане на отзив', link: /^Отваряне на формуляра/, words: 'само това, което напишете', never: ['името ви', 'имейла ви', 'работното ви пространство', 'страницата, на която сте'] },
} as const;

describe.each(['en', 'bg'] as const)('Send feedback (%s)', (locale) => {
    beforeEach(() => {
        mockLocale = locale;
        window.history.replaceState({}, '', '/t/acme/pm/projects/SECRET?item=SECRET-12');
    });
    const says = SAYS[locale];

    it('says that only the person\'s words are sent, before it opens anything', async () => {
        const opened = jest.spyOn(window, 'open').mockReturnValue(null);
        const fetched = jest.fn();
        global.fetch = fetched as unknown as typeof fetch;
        const { baseElement } = render(<SendFeedback href={FORM} />);
        expect(screen.queryByRole('dialog')).toBeNull();
        await userEvent.click(screen.getByRole('button', { name: says.button }));

        const dialog = await screen.findByRole('dialog');
        const rules = within(dialog).getAllByRole('listitem').map((li) => li.textContent ?? '');
        expect(rules[0]).toContain(says.words);
        for (const never of says.never) expect(rules[0]).toContain(never);
        // The app itself sends nothing and opens nothing.
        expect(opened).not.toHaveBeenCalled();
        expect(fetched).not.toHaveBeenCalled();
        expect(await axe(baseElement)).toHaveNoViolations();
    });

    it("opens the deployment's address to the letter, and does not say where from", async () => {
        render(<SendFeedback href={FORM} />);
        await userEvent.click(screen.getByRole('button', { name: says.button }));
        const link = await screen.findByRole('link', { name: says.link });
        expect(link.getAttribute('href')).toBe(FORM);
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noopener noreferrer');
        expect(link).toHaveAttribute('referrerpolicy', 'no-referrer');
    });
});
