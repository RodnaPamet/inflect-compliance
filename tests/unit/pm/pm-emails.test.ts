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
import { withRecordPdfNote } from '@/lib/modules/pm/record-email';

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
        await expect(buildPmEmail('PM_NO_SUCH_TYPE' as never, {}, 'en')).rejects.toThrow('no template for PM_NO_SUCH_TYPE');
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

describe("the PM emails to members (A12e)", () => {
    const act = { name: 'Ana', who: 'Boris', label: '[WEB-1] Ship it (Bug)', link: 'https://app.example/t/a/pm/work-items/WEB-1' };

    it('say who did what to which item, with one link, in both languages', async () => {
        const en = await buildPmEmail('PM_WORK_ITEM_ASSIGNED', act, 'en');
        expect(en.subject).toBe('Assigned to you: [WEB-1] Ship it (Bug)');
        expect(en.bodyText).toBe('Hi Ana,\n\nBoris assigned you a work item:\n\n  [WEB-1] Ship it (Bug)\n\nOpen the work item: https://app.example/t/a/pm/work-items/WEB-1');
        expect(en.bodyHtml).toContain('href="https://app.example/t/a/pm/work-items/WEB-1"');
        expect((await buildPmEmail('PM_WORK_ITEM_WAITING_ON', act, 'bg')).bodyText).toContain('Boris отбеляза, че работен елемент изчаква вас:');
        expect((await buildPmEmail('PM_WORK_ITEM_MENTIONED', { ...act, where: 'comment' }, 'en')).bodyText).toContain('Boris mentioned you in a comment on a work item:');
        expect((await buildPmEmail('PM_WORK_ITEM_MENTIONED', { ...act, who: null, where: 'description' }, 'bg')).bodyText).toContain('Някой ви спомена в описанието на работен елемент:');
    });

    it('name nobody when a job or a key did it', async () => {
        expect((await buildPmEmail('PM_WORK_ITEM_ASSIGNED', { ...act, who: null }, 'en')).bodyText).toContain('You were assigned a work item:');
        expect((await buildPmEmail('PM_WORK_ITEM_WAITING_ON', { ...act, who: null }, 'en')).bodyText).toContain('A work item is now waiting on you:');
    });

    it('say of a comment of an agent without a name that an agent wrote it, for whom, in both languages (6.3e)', async () => {
        const by = { ...act, who: 'An agent (Boris)' };
        expect((await buildPmEmail('PM_WORK_ITEM_COMMENTED', by, 'en')).bodyText).toContain('An agent (Boris) commented');
        const bg = (await buildPmEmail('PM_WORK_ITEM_COMMENTED', by, 'bg')).bodyText;
        expect(bg).toContain('Агент (Boris)');
        expect(bg).not.toContain('An agent');
    });

    it('ask for a review and tell a return, naming the step and who, in both languages (A13d)', async () => {
        const review = { ...act, step: 'Legal: "final"' };
        const asked = await buildPmEmail('PM_WORK_ITEM_REVIEW_REQUESTED', review, 'en');
        expect(asked.subject).toBe('Your review is requested: [WEB-1] Ship it (Bug)');
        expect(asked.bodyText).toContain('Boris asks you to review a work item at the step "Legal: "final"":\n\n  [WEB-1] Ship it (Bug)');
        expect((await buildPmEmail('PM_WORK_ITEM_REVIEW_REQUESTED', { ...review, who: null }, 'en')).bodyText).toContain('You are asked to review a work item at the step');
        expect((await buildPmEmail('PM_WORK_ITEM_REVIEW_REQUESTED', review, 'bg')).bodyText).toContain('Boris ви моли да прегледате работен елемент на етапа „Legal: "final"“:');
        const returned = await buildPmEmail('PM_WORK_ITEM_REVIEW_RETURNED', review, 'en');
        expect(returned.subject).toBe('A work item was returned: [WEB-1] Ship it (Bug)');
        expect(returned.bodyText).toContain('Boris returned a work item at the review step');
        expect(returned.bodyText).toContain('Open the work item: https://app.example/t/a/pm/work-items/WEB-1');
        expect((await buildPmEmail('PM_WORK_ITEM_REVIEW_RETURNED', { ...review, who: null }, 'bg')).bodyText).toContain('Проверяващ върна работен елемент на етапа');
        await expect(buildPmEmail('PM_WORK_ITEM_REVIEW_RETURNED', act, 'en')).rejects.toThrow('needs step');
    });

    it('ask for a sign-off, naming the section and the record, in both languages (A33d)', async () => {
        const asked = { name: 'Ana', label: 'Inside', record: '"Monday" (Opening, Depot)', link: 'https://app.example/t/a/pm/checklists/records/r1' };
        const en = await buildPmEmail('PM_CHECKLIST_SIGN_OFF_REQUESTED', asked, 'en');
        expect(en.subject).toBe('Your sign-off is requested: Inside');
        expect(en.bodyText).toContain('A section of the checklist record "Monday" (Opening, Depot) is ready for your sign-off:\n\n  Inside');
        expect(en.bodyText).toContain('Open the checklist record: https://app.example/t/a/pm/checklists/records/r1');
        expect((await buildPmEmail('PM_CHECKLIST_SIGN_OFF_REQUESTED', asked, 'bg')).bodyText).toContain('Раздел от протокола "Monday" (Opening, Depot) е готов за заверка от вас:');
        await expect(buildPmEmail('PM_CHECKLIST_SIGN_OFF_REQUESTED', { ...asked, record: null }, 'en')).rejects.toThrow('needs record');
    });

    it('say what a completed checklist record came to, and of its PDF only what is true as it leaves (A33e)', async () => {
        const done = { name: 'Ana', label: '"Monday" (Opening, Depot)', passed: '12', failed: '1', notApplicable: '0', opened: '1', link: 'https://app.example/t/a/pm/checklists/records/r1' };
        const en = await buildPmEmail('PM_CHECKLIST_RECORD_COMPLETED', done, 'en');
        expect(en.subject).toBe('Checklist record completed: "Monday" (Opening, Depot)');
        expect(en.bodyText).toContain('A checklist record was completed: 12 passed, 1 failed, 0 not applicable, work items opened: 1.\n\n  "Monday" (Opening, Depot)\n\nThe PDF is not available as an attachment. Open the checklist record to see it.\n\nOpen the checklist record: https://app.example/t/a/pm/checklists/records/r1');
        const attached = await withRecordPdfNote(en, 'attached');
        expect(attached.bodyText).toBe(en.bodyText.replace('The PDF is not available as an attachment. Open the checklist record to see it.', "The checklist record's PDF is attached."));
        expect(attached.bodyHtml).toContain('The checklist record&#39;s PDF is attached.');
        expect(attached.bodyHtml).not.toContain('not available');
        // In the language the email was written in, and past a name that says the same words.
        const named = await buildPmEmail('PM_CHECKLIST_RECORD_COMPLETED', { ...done, label: 'PDF файлът не може да бъде прикачен. Отворете протокола, за да го видите.' }, 'bg');
        const bg = (await withRecordPdfNote(named, 'tooLarge')).bodyText;
        expect(bg.split('PDF файлът не може да бъде прикачен.')).toHaveLength(2);
        expect(bg).toContain('PDF файлът е твърде голям, за да бъде прикачен. Отворете протокола, за да го изтеглите.');
        await expect(buildPmEmail('PM_CHECKLIST_RECORD_COMPLETED', { ...done, failed: null }, 'en')).rejects.toThrow('needs failed');
    });

    it("tell what became of an agent session in its bell's own words, the item apart, in both languages (6.3b)", async () => {
        const told = { ...act, who: null, title: 'An agent has a question', message: 'The agent Helper asks something about a work item.' };
        const en = await buildPmEmail('PM_DELEGATE_QUESTION', told, 'en');
        expect(en.subject).toBe('An agent has a question: [WEB-1] Ship it (Bug)');
        expect(en.bodyText).toBe('Hi Ana,\n\nThe agent Helper asks something about a work item.\n\n  [WEB-1] Ship it (Bug)\n\nOpen the work item: https://app.example/t/a/pm/work-items/WEB-1');
        const bg = await buildPmEmail('PM_DELEGATE_QUESTION', told, 'bg');
        expect(bg.subject).toBe('Агент има въпрос: [WEB-1] Ship it (Bug)');
        expect(bg.bodyText).toContain('Агентът Helper има въпрос по работен елемент.');
        const started = { ...told, title: 'Your work item was handed to an agent', message: 'Someone handed a work item to an agent.' };
        expect((await buildPmEmail('PM_DELEGATE_STARTED', started, 'bg')).bodyText).toContain('Някой възложи работен елемент на агент.');
        const ended = { ...told, title: 'Agent session ended', message: 'Boris stopped the agent Helper from working on a work item.' };
        expect((await buildPmEmail('PM_DELEGATE_ENDED', ended, 'bg')).bodyText).toContain('Boris спря работата на агента Helper по работен елемент.');
        await expect(buildPmEmail('PM_DELEGATE_ENDED', act, 'en')).rejects.toThrow('needs title');
    });

    it("tell of a status report in its bell's own words, with a link to it and nothing it says, in both languages (7.4c)", async () => {
        const told = {
            name: 'Ada',
            label: 'Weekly (Platform)',
            title: 'Status report corrected',
            message: '"Weekly" (Platform) for 2026-12-14 to 2026-12-20 was corrected. It replaces the one filed on 2026-12-21.',
            link: 'https://app.example/t/acme/pm/projects/PLT/status/reports/r1',
        };
        const en = await buildPmEmail('PM_STATUS_REPORT_FILED', told, 'en');
        expect(en.subject).toBe('Status report corrected: Weekly (Platform)');
        expect(en.bodyText).toContain('for Dec 14, 2026 to Dec 20, 2026 was corrected. It replaces the one filed on Dec 21, 2026.');
        expect(en.bodyText).toContain(told.link);
        const bg = await buildPmEmail('PM_STATUS_REPORT_FILED', told, 'bg');
        expect(bg.bodyText).toContain('Здравейте, Ada');
        expect(bg.bodyText).toContain('от 14.12.2026 г. до 20.12.2026 г. е поправен. Той заменя приключения на 21.12.2026 г. отчет.');
        expect(bg.bodyText).not.toMatch(/was corrected|2026-12/);
        const drafted = { ...told, title: 'Status report to finish', message: 'The draft of "Weekly" (Platform) for 2026-12-14 to 2026-12-20 is waiting for you to finish and file it.' };
        expect((await buildPmEmail('PM_STATUS_REPORT_DRAFTED', drafted, 'en')).bodyText).toContain('is waiting for you to finish and file it.');
        expect((await buildPmEmail('PM_STATUS_REPORT_DRAFTED', drafted, 'bg')).subject).not.toContain('Status report');
        await expect(buildPmEmail('PM_STATUS_REPORT_FILED', { ...told, message: null }, 'en')).rejects.toThrow('needs message');
    });

    it('list the items of one action in one email', async () => {
        const fields = { name: 'Ana', who: 'Boris', items: [{ label: '[WEB-1] One' }, { label: '[WEB-2] Two' }], link: 'https://app.example/t/a/pm' };
        const en = await buildPmEmail('PM_WORK_ITEM_ASSIGNED', fields, 'en');
        expect(en.subject).toBe('2 work items assigned to you');
        expect(en.bodyText).toContain('Boris assigned you 2 work items:\n\n  [WEB-1] One\n  [WEB-2] Two');
        expect((await buildPmEmail('PM_WORK_ITEM_ASSIGNED', { ...fields, who: null }, 'bg')).bodyText).toContain('Възложени са ви 2 работни елемента:');
    });

    it("escape a title in the HTML and keep it to one line in the subject", async () => {
        const email = await buildPmEmail('PM_WORK_ITEM_ASSIGNED', { ...act, label: '[WEB-1] <b>\r\nBcc: x@y' }, 'en');
        expect(email.subject).not.toMatch(/[\r\n]/);
        expect(email.bodyHtml).toContain('&lt;b&gt;');
        expect(email.bodyHtml).not.toContain('<b>');
    });

    it("a returned week names the week and who returned it, never why (A20a)", async () => {
        const fields = { name: 'Ana', who: 'Boris', week: '2026-12-14', reopened: null, link: 'https://app.example/t/a/pm/time?week=2026-12-14' };
        const en = await buildPmEmail('PM_TIMESHEET_RETURNED', fields, 'en');
        expect(en.bodyText).toBe('Hi Ana,\n\nBoris returned your timesheet. Open it to see why.\n\n  Week of Dec 14, 2026\n\nOpen your week: https://app.example/t/a/pm/time?week=2026-12-14');
        expect((await buildPmEmail('PM_TIMESHEET_RETURNED', { ...fields, reopened: 'yes' }, 'en')).bodyText).toContain('reopened');
        for (const who of ['Boris', null]) expect((await buildPmEmail('PM_TIMESHEET_RETURNED', { ...fields, who }, 'bg')).bodyText).toMatch(/върн/);
    });

    it("a page's mention names who and the page, never its text (A26a)", async () => {
        const fields = { name: 'Ana', who: 'Boris', label: 'Launch plan', link: 'https://app.example/t/a/pm/pages/p1' };
        const en = await buildPmEmail('PM_PAGE_MENTIONED', fields, 'en');
        expect(en.subject).toBe('Mentioned on the page Launch plan');
        expect(en.bodyText).toBe('Hi Ana,\n\nBoris mentioned you on a page:\n\n  Launch plan\n\nOpen the page: https://app.example/t/a/pm/pages/p1');
        const bg = await buildPmEmail('PM_PAGE_MENTIONED', { ...fields, who: null }, 'bg');
        expect(bg.bodyText).toContain('Някой ви спомена на страница:');
    });

    it("a rule's notice names the rule, says its words and opens what it is about (A35c)", async () => {
        const fields = { name: 'Ana', rule: 'Tell Legal', words: 'WEB-1 waits for you', opens: 'item', link: 'https://app.example/t/a/pm/work-items/WEB-1' };
        const en = await buildPmEmail('PM_AUTOMATION_NOTICE', fields, 'en');
        expect(en.subject).toBe('Automation: Tell Legal');
        expect(en.bodyText).toBe('Hi Ana,\n\nThe automation rule "Tell Legal" sent you this notice:\n\n  WEB-1 waits for you\n\nOpen the work item: https://app.example/t/a/pm/work-items/WEB-1');
        expect((await buildPmEmail('PM_AUTOMATION_NOTICE', { ...fields, opens: 'page' }, 'en')).bodyText).toContain('Open the page:');
        expect((await buildPmEmail('PM_AUTOMATION_NOTICE', { ...fields, opens: null }, 'en')).bodyText).toContain('Open your work:');
        expect((await buildPmEmail('PM_AUTOMATION_NOTICE', fields, 'bg')).bodyText).toContain('Правилото за автоматизация „Tell Legal“ ви изпрати това известие:');
        expect((await buildPmEmail('PM_AUTOMATION_NOTICE', { ...fields, words: '<b>x</b>' }, 'en')).bodyHtml).not.toContain('<b>x</b>');
    });

    it('the digest groups the items due and words each bell in the workspace language', async () => {
        const fields = {
            name: 'Ana',
            homeLink: 'https://app.example/t/a/pm',
            preferencesLink: 'https://app.example/t/a/pm/inbox/notification-preferences',
            due: [
                { key: 'WEB-1', title: 'Late', dueDate: '2030-03-08', group: 'OVERDUE', waitingOnYou: null, link: 'https://app.example/1' },
                { key: 'WEB-2', title: 'Soon', dueDate: '2030-03-12', group: 'SOON', waitingOnYou: 'yes', link: 'https://app.example/2' },
            ],
            moreDue: '3',
            bells: [{ type: 'PM_WORK_ITEM_WATCH_UPDATE', title: 'Watched work item updated', message: 'WEB-3 "Board": new comment', link: 'https://app.example/3' }],
            moreBells: '0',
        };
        const en = await buildPmEmail('PM_NOTIFICATION_DIGEST', fields, 'en');
        expect(en.subject).toBe('Your daily digest: 5 work items due, 1 notification');
        expect(en.bodyText).toContain('Overdue (1)\n  [WEB-1] Late, due Mar 8, 2030 https://app.example/1');
        expect(en.bodyText).toContain('Due soon (1)\n  [WEB-2] Soon, due Mar 12, 2030 (waiting on you) https://app.example/2\nAnd 3 more');
        expect(en.bodyText).not.toContain('Due today');
        expect(en.bodyText).toContain('Change your notification preferences: https://app.example/t/a/pm/inbox/notification-preferences');
        expect(en.bodyText).toContain('  Watched work item updated: WEB-3 "Board": new comment https://app.example/3');
        const bg = await buildPmEmail('PM_NOTIFICATION_DIGEST', fields, 'bg');
        expect(bg.subject).toBe('Дневен преглед: 5 работни елемента със срок, 1 известие');
        expect(bg.bodyText).toContain('Промяна в наблюдаван работен елемент: WEB-3 "Board": нов коментар');
        expect(bg.bodyText).toContain('(изчаква вас)');
        // A day in a bell is written as the workspace's language writes one.
        const dated = await buildPmEmail('PM_NOTIFICATION_DIGEST', { ...fields, bells: [{ type: 'PM_WORK_ITEM_WATCH_UPDATE', title: 'Watched work item updated', message: 'WEB-3 "Board": due date 2030-03-12', link: null }] }, 'bg');
        expect(dated.bodyText).toContain('WEB-3 "Board": срок 12.03.2030');
        // A sentence nobody can read back goes out as stored.
        const odd = await buildPmEmail('PM_NOTIFICATION_DIGEST', { ...fields, due: [], moreDue: '0', bells: [{ type: 'PM_WORK_ITEM_WATCH_UPDATE', title: 'Old title', message: 'old words', link: null }] }, 'bg');
        expect(odd.bodyText).toContain('Old title: old words');
        expect(odd.bodyText).not.toContain('Работни елементи със срок');
    });
});
