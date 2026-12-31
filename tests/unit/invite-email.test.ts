/**
 * Unit test — sendInviteEmail.
 *
 * Invites previously minted a URL but never emailed it. This locks the
 * send contract: the acceptance URL + recipient reach the mailer, and
 * delivery is fail-open (a mailer outage returns { sent: false }, never
 * throws — invite creation must not fail on a mail problem).
 */

const sendEmailMock = jest.fn();

jest.mock('@/lib/mailer', () => ({
    sendEmail: (...a: unknown[]) => sendEmailMock(...a),
}));

const readWorkspaceLocaleMock = jest.fn(async () => 'en');
jest.mock('@/lib/i18n/workspace-text', () => ({
    ...jest.requireActual('@/lib/i18n/workspace-text'),
    readWorkspaceLocale: (...a: unknown[]) => readWorkspaceLocaleMock(...(a as [])),
}));

import { sendInviteEmail } from '@/lib/email/invite-email';

const baseParams = {
    to: 'invitee@example.com',
    acceptUrl: 'https://app.example.io/invite/org/tok123',
    kind: 'organization' as const,
    spaceName: 'acme-org',
    roleLabel: 'Org admin',
    invitedByName: 'Dana Admin',
    expiresAt: new Date('2026-06-10T00:00:00Z'),
    now: new Date('2026-06-03T00:00:00Z'),
};

describe('sendInviteEmail', () => {
    beforeEach(() => sendEmailMock.mockReset());

    it('sends to the recipient with the acceptance URL in the body', async () => {
        sendEmailMock.mockResolvedValue({ delivered: true });
        const res = await sendInviteEmail(baseParams);

        expect(res).toEqual({ sent: true });
        expect(sendEmailMock).toHaveBeenCalledTimes(1);
        const msg = sendEmailMock.mock.calls[0][0];
        expect(msg.to).toBe('invitee@example.com');
        expect(msg.subject).toContain('acme-org');
        expect(msg.text).toContain('https://app.example.io/invite/org/tok123');
        expect(msg.html).toContain('https://app.example.io/invite/org/tok123');
        // 2026-06-03 → 2026-06-10 = 7 days
        expect(msg.text).toContain('7 days');
    });

    it('is fail-open: a mailer error returns { sent: false } and does not throw', async () => {
        sendEmailMock.mockRejectedValue(new Error('SMTP down'));
        await expect(sendInviteEmail(baseParams)).resolves.toEqual({
            sent: false,
        });
    });

    it('reports { sent: false } when no transport is configured (the console sink delivers nothing)', async () => {
        sendEmailMock.mockResolvedValue({ delivered: false });
        await expect(sendInviteEmail(baseParams)).resolves.toEqual({ sent: false });
        expect(sendEmailMock).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['en', 'Questions, or something wrong? Write to help@example.com.'],
        ['bg', 'Имате въпрос или нещо не е наред? Пишете на help@example.com.'],
    ] as const)('ends with the support address, where the deployment names one (%s)', async (locale, line) => {
        sendEmailMock.mockResolvedValue({ delivered: true });
        await sendInviteEmail({ ...baseParams, locale });
        expect(sendEmailMock.mock.calls[0][0].text).not.toContain('help@example.com');
        process.env.SUPPORT_EMAIL = 'help@example.com';
        try {
            await sendInviteEmail({ ...baseParams, locale });
        } finally {
            delete process.env.SUPPORT_EMAIL;
        }
        const { text, html } = sendEmailMock.mock.calls[1][0];
        expect(text.split('\n').at(-1)).toBe(line);
        expect(html).toContain(line);
    });

    it('handles a missing inviter name gracefully', async () => {
        sendEmailMock.mockResolvedValue({ delivered: true });
        await sendInviteEmail({ ...baseParams, invitedByName: null });
        const msg = sendEmailMock.mock.calls[0][0];
        expect(msg.text).toContain("You've been invited");
    });

    // #5996, owner decision 2026-11-28: every email in the workspace's language.
    describe('language', () => {
        beforeEach(() => sendEmailMock.mockResolvedValue({ delivered: true }));

        it('a workspace invite is written in the workspace\'s default language, role included', async () => {
            readWorkspaceLocaleMock.mockResolvedValueOnce('bg');
            await sendInviteEmail({ ...baseParams, kind: 'workspace', spaceName: 'acme', roleLabel: 'Editor', role: 'EDITOR', tenantId: 't-1' });
            const msg = sendEmailMock.mock.calls[0][0];
            expect(msg.subject).toBe('Покана за присъединяване към acme в Inflect');
            expect(msg.text).toContain('Dana Admin ви покани да се присъедините към работното пространство „acme“ в Inflect като редактор.');
            expect(msg.text).toContain('Връзката изтича след 7 дни.');
        });

        it('an organization invite reads no workspace and stays English', async () => {
            readWorkspaceLocaleMock.mockClear();
            await sendInviteEmail(baseParams);
            expect(readWorkspaceLocaleMock).not.toHaveBeenCalled();
            expect(sendEmailMock.mock.calls[0][0].text).toContain('Dana Admin invited you to join the organization "acme-org" on Inflect as Org admin.');
        });

        it('escapes the names people chose in the HTML', async () => {
            await sendInviteEmail({ ...baseParams, spaceName: '<b>acme</b>', invitedByName: 'Dana <script>' });
            const html = sendEmailMock.mock.calls[0][0].html as string;
            expect(html).not.toContain('<b>acme</b>');
            expect(html).not.toContain('<script>');
            expect(html).toContain('&lt;b&gt;acme&lt;/b&gt;');
        });

        it('falls back to English when the workspace\'s language cannot be read, and still sends', async () => {
            readWorkspaceLocaleMock.mockRejectedValueOnce(new Error('db down'));
            const res = await sendInviteEmail({ ...baseParams, kind: 'workspace', role: 'EDITOR', tenantId: 't-1' });
            expect(res).toEqual({ sent: true });
            expect(sendEmailMock.mock.calls[0][0].subject).toBe('Invitation to join acme-org on Inflect');
        });
    });
});
