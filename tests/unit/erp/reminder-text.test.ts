/** P31 — what a payment reminder says, in both languages, before anybody sends it. */
import { reminderText, type ReminderFacts } from '@/lib/erp/reminder-text';

const FACTS: ReminderFacts = {
    stage: 'OVERDUE_30', documentRef: '0000000007', customerName: 'Купувач ООД', issuerName: 'Продавач ООД', dueDay: '2026-04-30', asOfDay: '2026-05-30',
    owedMinor: 120_000_00, currency: 'EUR', charges: null,
};
const CHARGES = { interestMinor: 1015, costMinor: 4000, days: 30, fromDay: '2026-05-01', toDay: '2026-05-30', daysLeftOut: 0 };

describe('a payment reminder', () => {
    test('names the document, the day and the amount, and both parties, in Bulgarian and English', () => {
        const t = reminderText(FACTS);
        expect(t.bg.subject).toBe('Просрочено плащане: документ 0000000007');
        expect(t.bg.body).toContain('изтече на 30.04.2026 г. Към 30.05.2026 г. не сме получили 120\u00a0000,00\u00a0евро.');
        expect(t.en.body).toContain('was due on 30 April 2026. As of 30 May 2026 we have not received EUR\u00a0120,000.00.');
        for (const body of [t.bg.body, t.en.body]) {
            expect(body.includes(FACTS.customerName)).toBe(true);
            expect(body.endsWith(FACTS.issuerName)).toBe(true);
        }
    });

    test('names the amount on an invoice in another currency, and only then', () => {
        const t = reminderText({ ...FACTS, original: { amountMinor: 130_008_00, currency: 'USD' } });
        expect(t.bg.body).toContain('Фактурата е за 130\u00a0008,00\u00a0USD. Сумата по-горе е в евро по курса във фактурата.');
        expect(t.en.body).toContain('The invoice is for USD\u00a0130,008.00. The amount above is in euro at the rate on the invoice.');
        expect(reminderText(FACTS).bg.body).not.toContain('по курса');
    });

    test('says nothing of interest unless it was asked for', () => {
        const t = reminderText(FACTS);
        expect(t.bg.body).not.toMatch(/лихва|разноски/);
        expect(t.en.body).not.toMatch(/interest|costs/);
    });

    test('with the charges it names the law, the days counted, each amount and their sum', () => {
        const t = reminderText({ ...FACTS, charges: CHARGES });
        expect(t.bg.body).toContain('чл. 309а от Търговския закон');
        expect(t.bg.body).toContain('10,15\u00a0евро за 30 дни, от 01.05.2026 до 30.05.2026 г. Искаме и разноски за събиране 40,00\u00a0евро. Общо за плащане: 120\u00a0050,15\u00a0евро.');
        expect(t.en.body).toContain('EUR\u00a010.15 for 30 days, from 1 May 2026 to 30 May 2026.');
        expect(t.en.body).toContain('In total: EUR\u00a0120,050.15.');
        expect(t.bg.body).not.toMatch(/\.\.|г\. г\./);
    });

    test('says so when late days before 2026 are not counted', () => {
        expect(reminderText({ ...FACTS, charges: { ...CHARGES, daysLeftOut: 12 } }).bg.body).toContain('Дните преди 1 януари 2026 г. не са включени');
    });

    test('never asks for interest before the payment is late', () => {
        const t = reminderText({ ...FACTS, stage: 'DUE_SOON', charges: CHARGES });
        expect(t.bg.body).not.toMatch(/лихва/);
        expect(t.en.body).toContain('is due on 30 April 2026');
    });
});
