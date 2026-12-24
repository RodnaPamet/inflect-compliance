/**
 * Which words an invitation uses for the role, and what happens when a read
 * fails: an audit firm names its roles in its own words, the caller's locale
 * and edition are used without reading the workspace, and an unreadable
 * language, an unreadable edition or a mailer failure (Error or not) never
 * stops the send or throws.
 */
const mockSendEmail = jest.fn();
const mockReadWorkspaceLocale = jest.fn();
const mockReadTenantEdition = jest.fn();
const mockWarn = jest.fn();

jest.mock('@/lib/mailer', () => ({ sendEmail: (...a: unknown[]) => mockSendEmail(...a) }));
jest.mock('@/lib/prisma', () => ({ prisma: {} }));
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...a: unknown[]) => mockWarn(...a), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/lib/edition/tenant-edition', () => ({
    readTenantEdition: (...a: unknown[]) => mockReadTenantEdition(...a),
}));
jest.mock('@/lib/i18n/workspace-text', () => ({
    ...jest.requireActual('@/lib/i18n/workspace-text'),
    readWorkspaceLocale: (...a: unknown[]) => mockReadWorkspaceLocale(...a),
}));

import { sendInviteEmail } from '@/lib/email/invite-email';

const base = {
    to: 'maria@example.com',
    acceptUrl: 'https://app.example.test/invite/tok',
    kind: 'workspace' as const,
    spaceName: 'Northwind Audit',
    roleLabel: 'Fallback label',
    invitedByName: 'Petar',
    expiresAt: new Date('2026-06-10T00:00:00Z'),
    now: new Date('2026-06-03T00:00:00Z'),
};

function sentText(): string {
    return (mockSendEmail.mock.calls[0][0] as { text: string }).text;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockSendEmail.mockResolvedValue({ delivered: true });
    mockReadWorkspaceLocale.mockResolvedValue('en');
    mockReadTenantEdition.mockResolvedValue('COMPLIANCE');
});

describe('role wording', () => {
    it("names an audit firm's role in the firm's words", async () => {
        mockReadTenantEdition.mockResolvedValue('AUDIT');
        await sendInviteEmail({ ...base, tenantId: 'tenant-1', role: 'ADMIN' });
        expect(mockReadTenantEdition).toHaveBeenCalledWith({ tenantId: 'tenant-1' });
        expect(sentText()).toContain('as Manager.');
    });

    it('uses the catalogue word for a role the firm does not reword', async () => {
        await sendInviteEmail({ ...base, edition: 'AUDIT', role: 'EDITOR' });
        expect(mockReadTenantEdition).not.toHaveBeenCalled();
        expect(sentText()).toContain('as Editor.');
    });

    it("uses the caller's label for an audit invite that names no role", async () => {
        await sendInviteEmail({ ...base, edition: 'AUDIT' });
        expect(sentText()).toContain('as Fallback label.');
    });

    it("uses the caller's locale without reading the workspace's", async () => {
        await sendInviteEmail({ ...base, tenantId: 'tenant-1', locale: 'en', role: 'READER' });
        expect(mockReadWorkspaceLocale).not.toHaveBeenCalled();
        expect(sentText()).toContain('as Reader.');
    });
});

describe('failures', () => {
    it.each([
        ['an Error', new Error('db down'), 'db down'],
        ['a non-Error', 'timeout', 'timeout'],
    ])('falls back to the whole product when the edition read throws %s', async (_l, thrown, message) => {
        mockReadTenantEdition.mockRejectedValue(thrown);
        await expect(sendInviteEmail({ ...base, tenantId: 'tenant-1', role: 'ADMIN' })).resolves.toEqual({ sent: true });
        expect(sentText()).toContain('as Admin.');
        expect(mockWarn).toHaveBeenCalledWith('invite.email_edition_unreadable', {
            component: 'invite-email',
            error: message,
        });
    });

    it('writes in English when the language read throws a non-Error', async () => {
        mockReadWorkspaceLocale.mockRejectedValue('no row');
        await expect(sendInviteEmail({ ...base, tenantId: 'tenant-1' })).resolves.toEqual({ sent: true });
        expect(mockWarn).toHaveBeenCalledWith('invite.email_locale_unreadable', {
            component: 'invite-email',
            error: 'no row',
        });
    });

    it('reports not sent when the mailer throws a non-Error', async () => {
        mockSendEmail.mockRejectedValue('smtp refused');
        await expect(sendInviteEmail({ ...base, kind: 'organization' })).resolves.toEqual({ sent: false });
        expect(mockWarn).toHaveBeenCalledWith('invite.email_send_failed', {
            component: 'invite-email',
            kind: 'organization',
            error: 'smtp refused',
        });
    });
});
