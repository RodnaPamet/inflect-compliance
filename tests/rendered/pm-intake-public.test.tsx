/** @jest-environment jsdom */

/**
 * The PM module's public intake forms in the browser (Islestone module A9b2;
 * Islestone's `tests/rendered/intake-public.test.tsx`, sub-phase 2.6b, same
 * licensor): the public page's form (the requester's name and address as the
 * form's rules ask, the update opt-in, the trap a person never reaches,
 * errors at their fields, no axe violations), the send (the proof-of-work's
 * counter and the trap beside the request, no credentials), the success
 * screen with the reference, each refusal in the page's own words and never
 * the server's, and the confirmation page's button. The builder's public
 * settings are in `pm-intake-settings.test.tsx`.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import * as React from 'react';

/** Which catalogue the page is given (the real page gets its workspace's; `intake-public-pages.test.ts`). */
let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const catalogues: Record<string, unknown> = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') };
    const useTranslations = (ns: string) => (key: string, params: Record<string, unknown> = {}) => {
        const text = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), catalogues[mockLocale]);
        return typeof text === 'string' ? text.replace(/\{(\w+)\}/g, (_, p: string) => String(params[p])) : `MISSING ${ns}.${key}`;
    };
    return { useTranslations, useLocale: () => mockLocale };
});
jest.mock('@/lib/pm/intake/pow', () => ({ ...jest.requireActual('@/lib/pm/intake/pow'), solveProofOfWork: jest.fn(async () => 4242) }));

import { ConfirmAddress } from '@/components/pm/intake/public/ConfirmAddress';
import { PublicIntakeForm } from '@/components/pm/intake/public/PublicIntakeForm';
import type { IntakeFormDefinition } from '@/lib/pm/intake/form-definition';

const ID = 'AbCdEfGhIjKlMnOpQrStUv';
const DEFINITION: IntakeFormDefinition = {
    intro: 'Tell us what broke.',
    confirmation: 'We read every request.',
    fields: [{ id: 'f1', kind: 'SHORT_TEXT', label: 'Where', required: false, customFieldId: null }],
    requester: { name: 'OPTIONAL', email: 'REQUIRED' },
};
const NOBODY: IntakeFormDefinition = { ...DEFINITION, requester: { name: 'OFF', email: 'OFF' } };

const show = (ui: React.ReactElement, locale: 'en' | 'bg' = 'en') => {
    mockLocale = locale;
    return render(<main>{ui}</main>);
};
const form = (definition = DEFINITION) => <PublicIntakeForm publicId={ID} name="Report a problem" definition={definition} token="tok" />;

const mockFetch = jest.fn();
const answer = (status: number, body: unknown) => mockFetch.mockResolvedValue({ ok: status < 400, status, json: async () => body });
const savedFetch = global.fetch;
beforeEach(() => {
    mockFetch.mockReset();
    global.fetch = mockFetch as unknown as typeof fetch;
});
afterAll(() => {
    global.fetch = savedFetch;
});
const sent = () => JSON.parse((mockFetch.mock.calls[0]![1] as RequestInit).body as string) as Record<string, unknown>;

describe('the public form', () => {
    it('asks for the requester as the rules say, keeps the trap out of reach, and has no axe violations', async () => {
        const { container } = show(form());
        expect(screen.getByRole('heading', { level: 1, name: 'Report a problem' })).toBeInTheDocument();
        expect(screen.getByLabelText(/^Your name/)).toBeInTheDocument();
        expect(screen.getByLabelText(/^Your email address/)).toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: 'Email me about this request' })).toBeInTheDocument();
        const trap = screen.getByLabelText('Leave this field empty');
        expect(trap).toHaveAttribute('tabindex', '-1');
        expect(trap).toHaveAttribute('autocomplete', 'off');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('asks for nobody when the rules are off', () => {
        show(form(NOBODY));
        expect(screen.queryByLabelText(/^Your name/)).toBeNull();
        expect(screen.queryByLabelText(/^Your email address/)).toBeNull();
        expect(screen.queryByRole('checkbox')).toBeNull();
    });

    it('refuses a missing required address at its field, in the page\'s language, and sends nothing', async () => {
        const { unmount } = show(form());
        await userEvent.type(screen.getByLabelText(/^Title/), 'Broken');
        await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
        expect(await screen.findByText('Give your email address.')).toBeInTheDocument();
        unmount();
        show(form(), 'bg');
        await userEvent.click(screen.getByRole('button', { name: 'Изпращане на заявката' }));
        expect(await screen.findByText('Напишете имейл адреса си.')).toBeInTheDocument();
        expect(screen.getByText('Напишете заглавие.')).toBeInTheDocument();
        expect(mockFetch).not.toHaveBeenCalled();
    });

    it('sends the token, the proof and the trap beside the request without credentials, then shows the reference', async () => {
        answer(201, { reference: 'ABCD1234', confirmation: 'We read every request.', updates: 'CONFIRM_PENDING' });
        show(form());
        await userEvent.type(screen.getByLabelText(/^Title/), 'Broken');
        await userEvent.type(screen.getByLabelText(/^Your email address/), 'ada@example.com');
        await userEvent.click(screen.getByRole('checkbox', { name: 'Email me about this request' }));
        await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
        await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
        expect(mockFetch).toHaveBeenCalledWith(`/api/pm-intake/forms/${ID}`, expect.objectContaining({ method: 'POST', credentials: 'omit' }));
        expect(sent()).toMatchObject({ token: 'tok', proof: 4242, website: '', request: { title: 'Broken', requesterEmail: 'ada@example.com', wantsUpdates: true } });
        expect(await screen.findByRole('heading', { name: 'Your request was sent.' })).toBeInTheDocument();
        expect(screen.getByText('We read every request.')).toBeInTheDocument();
        expect(screen.getByText('Reference: ABCD1234')).toBeInTheDocument();
        expect(screen.getByText(/We sent you an email/)).toBeInTheDocument();
        expect(screen.queryByRole('form')).toBeNull();
    });

    it('sends what a script typed into the trap', async () => {
        answer(201, { reference: 'ABCD1234', confirmation: '', updates: 'NONE' });
        show(form(NOBODY));
        await userEvent.type(screen.getByLabelText(/^Title/), 'Broken');
        await userEvent.type(screen.getByLabelText('Leave this field empty'), 'https://spam.example');
        await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
        await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));
        expect(sent()).toMatchObject({ website: 'https://spam.example', request: { title: 'Broken' } });
    });

    it.each([
        [429, 'FORM_RESTING', 'This form is not taking requests right now. Try again later.'],
        [409, 'CONFLICT', 'This page is out of date. Reload it and send the request again.'],
        [400, 'FORM_TOKEN_REFUSED', 'This page is out of date. Reload it and send the request again.'],
        [400, 'BAD_REQUEST', 'The request was not accepted. Check your answers and send it again.'],
        [500, 'INTERNAL', 'The request could not be sent. Try again.'],
    ])('a %s %s is said in the page\'s own words, and the answers are kept', async (status, code, words) => {
        answer(status, { error: { code, message: 'the server said so in English' } });
        show(form(NOBODY));
        await userEvent.type(screen.getByLabelText(/^Title/), 'Broken');
        await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
        expect(await screen.findByRole('alert')).toHaveTextContent(words);
        expect(screen.queryByText(/the server said so/)).toBeNull();
        expect(screen.getByLabelText(/^Title/)).toHaveValue('Broken');
    });

    it('a send that never reached the server says so', async () => {
        mockFetch.mockRejectedValue(new TypeError('Failed to fetch'));
        show(form(NOBODY), 'bg');
        await userEvent.type(screen.getByLabelText(/^Заглавие/), 'Счупено');
        await userEvent.click(screen.getByRole('button', { name: 'Изпращане на заявката' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('Заявката не можа да бъде изпратена. Опитайте отново.');
    });
});

describe('the confirmation page', () => {
    it('confirms only when the button is pressed', async () => {
        answer(200, { confirmed: true });
        const { container } = show(<ConfirmAddress token="t0k3n" opens />);
        expect(mockFetch).not.toHaveBeenCalled();
        expect(await axe(container)).toHaveNoViolations();
        await userEvent.click(screen.getByRole('button', { name: 'Confirm my address' }));
        await waitFor(() => expect(mockFetch).toHaveBeenCalledWith('/api/pm-intake/confirm', expect.objectContaining({ method: 'POST', credentials: 'omit' })));
        expect(sent()).toEqual({ token: 't0k3n' });
        expect(await screen.findByRole('status')).toHaveTextContent('Your address is confirmed');
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('offers no button for a link that no longer works, and says so', async () => {
        const { container } = show(<ConfirmAddress token="t0k3n" opens={false} />, 'bg');
        expect(screen.getByRole('alert')).toHaveTextContent('Тази връзка не е валидна или срокът ѝ е изтекъл.');
        expect(screen.queryByRole('button')).toBeNull();
        expect(mockFetch).not.toHaveBeenCalled();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says a spent link is not valid, and lets a failed one be tried again', async () => {
        answer(500, null);
        show(<ConfirmAddress token="t0k3n" opens />);
        await userEvent.click(screen.getByRole('button', { name: 'Confirm my address' }));
        expect(await screen.findByRole('alert')).toHaveTextContent('The address could not be confirmed. Try again.');
        answer(404, { error: { code: 'NOT_FOUND', message: 'x' } });
        await userEvent.click(screen.getByRole('button', { name: 'Confirm my address' }));
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This link is not valid or has expired.'));
        expect(screen.queryByRole('button')).toBeNull();
    });
});
