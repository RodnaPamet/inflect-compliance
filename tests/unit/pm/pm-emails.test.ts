/**
 * The PM module's email templates and Platform's module email seam
 * (Islestone module A9): each intake requester email in both languages, its
 * subject one line whatever the form's name holds, its HTML escaped, and the
 * seam answering `null` for a Platform type, the module's template for a
 * module's type, and a refusal for a module type with another module's payload
 * or no template.
 */
import { buildModuleEmail, isModuleEmailPayload, moduleOfEmailType } from '@/lib/modules/email-templates';
import { buildPmEmail, oneLine } from '@/lib/modules/pm/emails';

describe('the PM intake requester emails', () => {
    it('asks the requester to confirm their address, with the link', async () => {
        const email = await buildPmEmail('PM_INTAKE_CONFIRM_ADDRESS', { formName: 'Bug report', reference: 'AB12CD34', confirmUrl: 'https://app.example/pm-forms/confirm/tok' }, 'en');
        expect(email.subject).toBe('Confirm your email address for Bug report');
        expect(email.bodyText).toContain('You sent a request through the form "Bug report" (reference AB12CD34)');
        expect(email.bodyText).toContain('Confirm my address: https://app.example/pm-forms/confirm/tok');
        expect(email.bodyHtml).toContain('href="https://app.example/pm-forms/confirm/tok"');
    });

    it('tells a decline with its reason and explanation, and an acceptance and a merge by reference', async () => {
        const declined = await buildPmEmail('PM_INTAKE_DECLINED', { formName: 'Bug report', reference: 'AB12CD34', reasonLabel: 'Out of scope', explanation: 'Not ours.' }, 'en');
        expect(declined.subject).toBe('Request AB12CD34 declined');
        expect(declined.bodyText).toContain('Reason: Out of scope.');
        expect(declined.bodyText).toContain('Not ours.');
        expect((await buildPmEmail('PM_INTAKE_ACCEPTED', { formName: 'Bug report', reference: 'AB12CD34' }, 'en')).subject).toBe('Request AB12CD34 accepted');
        expect((await buildPmEmail('PM_INTAKE_MERGED', { formName: 'Bug report', reference: 'AB12CD34' }, 'en')).bodyText).toContain('handled together with an existing request');
    });

    it('is written in the workspace language', async () => {
        const email = await buildPmEmail('PM_INTAKE_ACCEPTED', { formName: 'Заявки', reference: 'AB12CD34' }, 'bg');
        expect(email.subject).toBe('Заявка AB12CD34 е приета');
        expect(email.bodyText.startsWith('Здравейте,')).toBe(true);
    });

    it("acknowledges an emailed request with its reply address, never the request's own words (A9c)", async () => {
        const fields = { formName: null, reference: 'AB12CD34', replyAddress: 'abcdefghjkmn+rtoken23456789@in.example.com' };
        const en = await buildPmEmail('PM_INTAKE_RECEIVED_ACK', fields, 'en');
        expect(en.subject).toContain('AB12CD34');
        expect(en.bodyText).toContain('abcdefghjkmn+rtoken23456789@in.example.com');
        const bg = await buildPmEmail('PM_INTAKE_RECEIVED_ACK', fields, 'bg');
        expect(bg.bodyText).toContain('abcdefghjkmn+rtoken23456789@in.example.com');
        expect(bg.bodyText.startsWith('Здравейте,')).toBe(true);
        await expect(buildPmEmail('PM_INTAKE_RECEIVED_ACK', { formName: null, reference: 'AB12CD34' }, 'en')).rejects.toThrow('needs replyAddress');
    });

    it('says "by email" about a request that came by no form, in both languages (A9c)', async () => {
        const fields = { formName: null, reference: 'AB12CD34', reasonLabel: 'Out of scope' };
        for (const type of ['PM_INTAKE_ACCEPTED', 'PM_INTAKE_DECLINED', 'PM_INTAKE_MERGED'] as const) {
            expect((await buildPmEmail(type, fields, 'en')).bodyText).toContain('Your request AB12CD34, sent by email, ');
            const bg = (await buildPmEmail(type, fields, 'bg')).bodyText;
            expect(bg).toContain('изпратена по имейл');
            expect(bg).not.toContain('формуляр');
        }
    });

    it("keeps a form's name to one line in the subject and escapes it in the HTML", async () => {
        const email = await buildPmEmail('PM_INTAKE_CONFIRM_ADDRESS', { formName: 'Bugs\r\nBcc: x@y <b>', reference: 'AB12CD34', confirmUrl: 'https://app.example/c' }, 'en');
        expect(email.subject).not.toMatch(/[\r\n]/);
        expect(email.bodyHtml).toContain('&lt;b&gt;');
        expect(email.bodyHtml).not.toContain('<b>');
        expect(oneLine('a\u0000b\nc')).toBe('a b c');
    });

    it('refuses a type it has no template for, and a missing field', async () => {
        await expect(buildPmEmail('PM_NOTIFICATION_DIGEST', {}, 'en')).rejects.toThrow('no template for PM_NOTIFICATION_DIGEST');
        await expect(buildPmEmail('PM_INTAKE_ACCEPTED', { formName: 'x' }, 'en')).rejects.toThrow('needs reference');
    });
});

describe("Platform's module email seam", () => {
    it('knows a module type by its prefix and leaves the rest to Platform', async () => {
        expect(moduleOfEmailType('PM_INTAKE_ACCEPTED')).toBe('PM');
        expect(moduleOfEmailType('TASK_ASSIGNED')).toBeNull();
        expect(await buildModuleEmail('TASK_ASSIGNED', { anything: true }, 'en')).toBeNull();
    });

    it("builds a module's type with that module's templates, and refuses another module's payload", async () => {
        const email = await buildModuleEmail('PM_INTAKE_ACCEPTED', { module: 'PM', fields: { formName: 'Bug report', reference: 'AB12CD34' } }, 'en');
        expect(email?.subject).toBe('Request AB12CD34 accepted');
        await expect(buildModuleEmail('PM_INTAKE_ACCEPTED', { module: 'CRM', fields: {} }, 'en')).rejects.toThrow('needs a PM payload');
        await expect(buildModuleEmail('PM_INTAKE_ACCEPTED', { formName: 'x' }, 'en')).rejects.toThrow('needs a PM payload');
        expect(isModuleEmailPayload({ module: 'PM', fields: {} })).toBe(true);
        expect(isModuleEmailPayload(null)).toBe(false);
    });
});
