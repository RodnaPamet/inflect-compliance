/**
 * Every email about an audit firm's workspace links to the audit domain
 * (Infleqt Audit 5a, owner decision 183), and leaves from its sender
 * (decision 182): the outbox and the invitation move each link from
 * `APP_URL` to the first configured audit host, and nothing else moves.
 */
const prisma = {
    notificationOutbox: { findMany: jest.fn(), updateMany: jest.fn() },
};
const mockSendEmail = jest.fn();
const mockReadTenantEdition = jest.fn();
const mockWarn = jest.fn();

jest.mock('@/lib/prisma', () => ({ __esModule: true, prisma, default: prisma }));
jest.mock('@/lib/mailer', () => ({ sendEmail: (...a: unknown[]) => mockSendEmail(...a) }));
jest.mock('@/lib/edition/tenant-edition', () => ({
    readTenantEdition: (...a: unknown[]) => mockReadTenantEdition(...a),
}));
jest.mock('@/lib/i18n/workspace-text', () => ({
    ...jest.requireActual('@/lib/i18n/workspace-text'),
    readWorkspaceLocale: async () => 'en',
}));
jest.mock('@/app-layer/notifications/settings', () => ({
    getTenantNotificationSettings: async () => ({
        enabled: true,
        defaultFromName: 'Infleqt Audit',
        defaultFromEmail: 'noreply@infleqt.io',
        complianceMailbox: null,
    }),
    tenantEmailEnvelope: jest.requireActual('@/app-layer/notifications/settings').tenantEmailEnvelope,
}));
jest.mock('@/lib/server/module-grants.server', () => ({ readHeldModulesByTenantIds: async () => new Map() }));
jest.mock('@/lib/observability/logger', () => ({
    logger: { warn: (...a: unknown[]) => mockWarn(...a), info: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { processOutbox } from '@/app-layer/notifications/processOutbox';
import { sendInviteEmail } from '@/lib/email/invite-email';
import {
    auditEditionOrigin,
    rebaseAppLinks,
    workspaceEmailOrigin,
} from '@/lib/edition/workspace-email-links';

const ENV_KEYS = ['APP_URL', 'AUDIT_EDITION_HOSTS', 'AUDIT_EDITION_SMTP_FROM', 'SMTP_FROM'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
    jest.clearAllMocks();
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    process.env.APP_URL = 'https://app.inflect.bg/';
    delete process.env.AUDIT_EDITION_HOSTS;
    process.env.AUDIT_EDITION_SMTP_FROM = 'noreply@infleqt.io';
    process.env.SMTP_FROM = 'noreply@inflect.bg';
    mockSendEmail.mockResolvedValue({ delivered: true });
    prisma.notificationOutbox.updateMany.mockResolvedValue({ count: 1 });
});

afterEach(() => {
    for (const k of ENV_KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
    }
});

describe('rebaseAppLinks', () => {
    const body =
        'Open https://app.inflect.bg/t/acme/client/requests/r1 or ' +
        '<a href="https://app.inflect.bg/t/acme/client">home</a>; ' +
        'vendor https://vendor.example/x, lookalike https://app.inflect.bg.evil.test/t/x';

    it("moves every link into the deployment to the audit domain for an audit firm's workspace", () => {
        const out = rebaseAppLinks(body, 'AUDIT');
        expect(out).toContain('https://audit.infleqt.io/t/acme/client/requests/r1');
        expect(out).toContain('href="https://audit.infleqt.io/t/acme/client"');
        expect(out).not.toContain('https://app.inflect.bg/');
    });

    it('leaves another site, and a host that only starts with the same letters, alone', () => {
        const out = rebaseAppLinks(body, 'AUDIT');
        expect(out).toContain('https://vendor.example/x');
        expect(out).toContain('https://app.inflect.bg.evil.test/t/x');
    });

    it('changes nothing for a workspace of the whole product', () => {
        expect(rebaseAppLinks(body, 'COMPLIANCE')).toBe(body);
    });

    it('changes nothing when APP_URL is unset (the links are relative)', () => {
        delete process.env.APP_URL;
        expect(rebaseAppLinks('see /t/acme/client', 'AUDIT')).toBe('see /t/acme/client');
    });

    it('takes the FIRST configured audit host, never a request host', () => {
        process.env.AUDIT_EDITION_HOSTS = 'audit.example.test, other.example.test';
        expect(auditEditionOrigin()).toBe('https://audit.example.test');
        expect(workspaceEmailOrigin('AUDIT')).toBe('https://audit.example.test');
        expect(workspaceEmailOrigin('COMPLIANCE')).toBe('https://app.inflect.bg');
    });
});

describe('processOutbox', () => {
    const row = (tenantId: string) => ({
        id: `o-${tenantId}`,
        tenantId,
        type: 'TASK_ASSIGNED',
        toEmail: 'client@example.test',
        subject: 'A request was returned',
        bodyText: 'Open https://app.inflect.bg/t/acme/client/requests/r1',
        bodyHtml: '<a href="https://app.inflect.bg/t/acme/client/requests/r1">Open</a>',
        attempts: 0,
        dedupeKey: `dk-${tenantId}`,
        sendAfter: new Date('2026-01-01T00:00:00Z'),
        sourceModules: [],
    });

    it("sends an audit firm's workspace email with audit-domain links, and another's unchanged", async () => {
        prisma.notificationOutbox.findMany.mockResolvedValue([row('audit-ws'), row('grc-ws')]);
        mockReadTenantEdition.mockImplementation(async ({ tenantId }: { tenantId: string }) =>
            tenantId === 'audit-ws' ? 'AUDIT' : 'COMPLIANCE',
        );

        const result = await processOutbox();
        expect(result.sent).toBe(2);

        const [audit, grc] = mockSendEmail.mock.calls.map((c) => c[0] as { text: string; html: string });
        expect(audit.text).toBe('Open https://audit.infleqt.io/t/acme/client/requests/r1');
        expect(audit.html).toBe('<a href="https://audit.infleqt.io/t/acme/client/requests/r1">Open</a>');
        expect(grc.text).toBe('Open https://app.inflect.bg/t/acme/client/requests/r1');
    });

    it('reads each workspace once per pass', async () => {
        prisma.notificationOutbox.findMany.mockResolvedValue([row('audit-ws'), { ...row('audit-ws'), id: 'o2' }]);
        mockReadTenantEdition.mockResolvedValue('AUDIT');
        await processOutbox();
        expect(mockReadTenantEdition).toHaveBeenCalledTimes(1);
    });

    it('keeps the deployment links, and still sends, when the edition cannot be read', async () => {
        prisma.notificationOutbox.findMany.mockResolvedValue([row('audit-ws')]);
        mockReadTenantEdition.mockRejectedValue(new Error('db down'));
        const result = await processOutbox();
        expect(result.sent).toBe(1);
        expect((mockSendEmail.mock.calls[0][0] as { text: string }).text).toContain('https://app.inflect.bg/t/acme');
        expect(mockWarn).toHaveBeenCalledWith('outbox: edition unreadable, links kept on APP_URL', expect.anything());
    });
});

describe('sendInviteEmail', () => {
    const base = {
        to: 'maria@example.test',
        acceptUrl: 'https://app.inflect.bg/invite/tok',
        kind: 'workspace' as const,
        spaceName: 'Northwind',
        roleLabel: 'Client',
        expiresAt: new Date('2026-06-10T00:00:00Z'),
        now: new Date('2026-06-03T00:00:00Z'),
    };
    const sent = () => mockSendEmail.mock.calls[0][0] as { text: string; html: string; from?: string };

    it("links an audit firm's invitation to the audit domain and sends it from the audit sender", async () => {
        mockReadTenantEdition.mockResolvedValue('AUDIT');
        await sendInviteEmail({ ...base, tenantId: 'audit-ws', role: 'CLIENT' });
        expect(sent().text).toContain('https://audit.infleqt.io/invite/tok');
        expect(sent().html).toContain('href="https://audit.infleqt.io/invite/tok"');
        expect(sent().text).not.toContain('app.inflect.bg');
        expect(sent().from).toBe('noreply@infleqt.io');
    });

    it("does the same for an audit firm's organization invitation, which names its edition", async () => {
        await sendInviteEmail({ ...base, kind: 'organization', edition: 'AUDIT', role: 'ORG_ADMIN' });
        expect(mockReadTenantEdition).not.toHaveBeenCalled();
        expect(sent().text).toContain('https://audit.infleqt.io/invite/tok');
    });

    it('leaves every other invitation on APP_URL and the deployment sender', async () => {
        mockReadTenantEdition.mockResolvedValue('COMPLIANCE');
        await sendInviteEmail({ ...base, tenantId: 'grc-ws', role: 'EDITOR' });
        expect(sent().text).toContain('https://app.inflect.bg/invite/tok');
        expect(sent().from).toBeUndefined();
    });
});
