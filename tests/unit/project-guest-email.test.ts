/**
 * The three emails about a guest's place in a project (Islestone module 8.4g): what they
 * say in both languages, that a name somebody chose is never markup in them, and that a
 * mail server that is away stops nothing.
 */
const mockSend = jest.fn();
jest.mock('@/lib/mailer', () => ({ sendEmail: (...a: unknown[]) => mockSend(...a) }));
const mockTenant = jest.fn();
jest.mock('@/lib/prisma', () => {
    const prisma = { tenant: { findUnique: (...a: unknown[]) => mockTenant(...a) } };
    return { __esModule: true, prisma, default: prisma };
});

import { sendProjectGuestEmail, type ProjectGuestEmail } from '@/lib/email/project-guest-email';
import { PM_GUEST_LEVELS } from '@/lib/modules/pm/contract/guest-routes';

const NOW = new Date('2027-03-01T09:00:00Z');
const mail: ProjectGuestEmail = {
    kind: 'INVITED', to: 'gita@partner.test', tenantId: 't-1', projectName: 'Bridge', level: 'READ', url: 'https://app.example.test/invite/abc',
    by: 'Ana Owner', expiresAt: new Date('2027-03-08T09:00:00Z'),
};
type Sent = { to: string; subject: string; text: string; html: string };
async function sent(over: Partial<ProjectGuestEmail> = {}): Promise<Sent> {
    mockSend.mockClear();
    expect(await sendProjectGuestEmail({ ...mail, ...over }, NOW)).toEqual({ sent: true });
    expect(mockSend).toHaveBeenCalledTimes(1);
    return mockSend.mock.calls[0][0] as Sent;
}

beforeEach(() => {
    mockSend.mockReset().mockResolvedValue({ delivered: true });
    mockTenant.mockReset().mockResolvedValue({ name: 'Acme Works', defaultLocale: 'en' });
});

it('an invitation says who invites, to what, for how long and for which address', async () => {
    const { to, subject, text, html } = await sent();
    expect([to, subject]).toEqual(['gita@partner.test', 'Invitation to the project Bridge']);
    for (const words of ['Ana Owner invited you', 'Bridge', 'Acme Works', 'You may read it.', 'https://app.example.test/invite/abc', '7 days', 'The invitation is for this email address']) expect(text).toContain(words);
    expect(html).toContain('href="https://app.example.test/invite/abc"');
});

it.each((['en', 'bg'] as const).flatMap((locale) => (['INVITED', 'ADDED', 'LEVEL'] as const).flatMap((kind) => PM_GUEST_LEVELS.flatMap((level) => ['Ana', null].map((by) => ({ locale, kind, level, by }))))))(
    '$kind at $level by $by in $locale has all of its words',
    async (over) => {
        const { subject, text, html } = await sent(over);
        // A word that is missing is written as its key, and a value that is missing in braces.
        expect([subject, text, html].join('\n')).not.toMatch(/projectGuest\.|invite\.|common\.|\{\w+\}|undefined|null/);
        expect(/[\u0400-\u04ff]/.test(text)).toBe(over.locale === 'bg');
        expect(text.includes('Ana')).toBe(over.by !== null);
    },
);

it('another project and another level say why they came, and speak of no invitation', async () => {
    for (const kind of ['ADDED', 'LEVEL'] as const) {
        const { text } = await sent({ kind, expiresAt: undefined, url: 'https://app.example.test/t/acme/pm/projects/BRG' });
        expect(text).toContain('because you are a guest of the project');
        expect(text).not.toMatch(/invit/i);
    }
});

it('is written in the workspace\u2019s language where none is given, and is sent when the workspace cannot be read', async () => {
    mockTenant.mockResolvedValue({ name: 'Акме', defaultLocale: 'bg' });
    expect((await sent()).subject).toBe('Покана за проекта Bridge');
    mockTenant.mockRejectedValue(new Error('no database'));
    expect((await sent()).subject).toBe('Invitation to the project Bridge');
});

it('a name somebody chose is text in it, never markup', async () => {
    mockTenant.mockResolvedValue({ name: '<i>Acme</i>', defaultLocale: 'en' });
    const { html } = await sent({ projectName: '<img src=x onerror=alert(1)>', by: '<a href="https://evil.test">Ana</a> {space}', url: 'https://app.example.test/"><script>' });
    for (const markup of ['<img', '<i>', '<script', '<a href="https://evil']) expect(html).not.toContain(markup);
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
});

it('says that nothing was sent when nobody received it, and never fails the act', async () => {
    mockSend.mockResolvedValue({ delivered: false });
    expect(await sendProjectGuestEmail(mail, NOW)).toEqual({ sent: false });
    mockSend.mockRejectedValue(new Error('SMTP down'));
    expect(await sendProjectGuestEmail(mail, NOW)).toEqual({ sent: false });
});

it('ends with the support address, where the deployment names one', async () => {
    process.env.SUPPORT_EMAIL = 'help@example.com';
    try {
        const { text, html } = await sent();
        expect(text.split('\n').at(-1)).toBe('Questions, or something wrong? Write to help@example.com.');
        expect(html).toContain('Write to help@example.com.');
    } finally {
        delete process.env.SUPPORT_EMAIL;
    }
});
