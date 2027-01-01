/**
 * What a payment reminder says (Inflect Business P31), pure: one text in
 * Bulgarian and one in English, built from the same facts, so the person who
 * reads it before it goes sees every word of it.
 *
 * The law's late interest and collection cost are in it only when the person
 * chose so, with the days they were counted over. Nothing here sends.
 *
 * @module lib/erp/reminder-text
 */
import { minorAsText } from './ledger';
import type { ErpReminderStage } from './open-items';

export interface ReminderCharges {
    interestMinor: number;
    costMinor: number;
    /** Late days the interest was counted over, and the first and last of them. */
    days: number;
    fromDay: string;
    toDay: string;
    /** Late days before 2026 are left out of the interest. */
    daysLeftOut: number;
}

export interface ReminderFacts {
    stage: ErpReminderStage;
    documentRef: string | null;
    customerName: string;
    issuerName: string;
    dueDay: string;
    asOfDay: string;
    owedMinor: number;
    currency: string;
    /** What the invoice itself is for, when it is in another currency than the books. */
    original?: { amountMinor: number; currency: string } | null;
    /** Only for a debt in euro. */
    charges: ReminderCharges | null;
}

export interface ReminderText {
    subject: string;
    body: string;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const bgDay = (day: string) => `${day.slice(8)}.${day.slice(5, 7)}.${day.slice(0, 4)} г.`;
const enDay = (day: string) => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;

function grouped(minor: number, separator: string, point: string): string {
    const [whole, cents] = minorAsText(minor).split('.');
    return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, separator)}${point}${cents}`;
}
const bgAmount = (minor: number, currency: string) => `${grouped(minor, '\u00a0', ',')}\u00a0${currency === 'EUR' ? 'евро' : currency}`;
const enAmount = (minor: number, currency: string) => `${currency}\u00a0${grouped(minor, ',', '.')}`;

function bulgarian(f: ReminderFacts): ReminderText {
    const doc = f.documentRef ? `документ ${f.documentRef}` : 'нашия документ';
    const owed = bgAmount(f.owedMinor, f.currency);
    const lines = [`До ${f.customerName}`];
    if (f.stage === 'DUE_SOON') {
        lines.push(`Напомняме Ви, че срокът за плащане по ${doc} е ${bgDay(f.dueDay)} Сумата за плащане е ${owed}.`);
    } else {
        lines.push(`Срокът за плащане по ${doc} изтече на ${bgDay(f.dueDay)} Към ${bgDay(f.asOfDay)} не сме получили ${owed}.`);
        if (f.stage === 'OVERDUE_30') lines.push('Забавата е вече тридесет или повече дни. Моля, платете сумата или ни пишете кога ще я платите.');
        else lines.push('Моля, платете сумата възможно най-скоро.');
    }
    if (f.original) lines.push(`Фактурата е за ${bgAmount(f.original.amountMinor, f.original.currency)}. Сумата по-горе е в евро по курса във фактурата.`);
    if (f.charges) {
        const c = f.charges;
        lines.push([
            `На основание чл. 309а от Търговския закон искаме и законна лихва за забава ${bgAmount(c.interestMinor, 'EUR')} за ${c.days} ${c.days === 1 ? 'ден' : 'дни'}, от ${bgDay(c.fromDay).replace(/ г\.$/, '')} до ${bgDay(c.toDay)}`,
            `Искаме и разноски за събиране ${bgAmount(c.costMinor, 'EUR')}.`,
            ...(c.daysLeftOut > 0 ? ['Дните преди 1 януари 2026 г. не са включени в лихвата.'] : []),
            `Общо за плащане: ${bgAmount(f.owedMinor + c.interestMinor + c.costMinor, 'EUR')}.`,
        ].join(' '));
    }
    lines.push('Ако вече сте платили, моля, не обръщайте внимание на това писмо.', f.issuerName);
    return { subject: `${f.stage === 'DUE_SOON' ? 'Наближава срокът за плащане' : 'Просрочено плащане'}: ${doc}`, body: lines.join('\n\n') };
}

function english(f: ReminderFacts): ReminderText {
    const doc = f.documentRef ? `document ${f.documentRef}` : 'our document';
    const owed = enAmount(f.owedMinor, f.currency);
    const lines = [`To ${f.customerName}`];
    if (f.stage === 'DUE_SOON') {
        lines.push(`This is a reminder that ${doc} is due on ${enDay(f.dueDay)}. The amount to pay is ${owed}.`);
    } else {
        lines.push(`The payment for ${doc} was due on ${enDay(f.dueDay)}. As of ${enDay(f.asOfDay)} we have not received ${owed}.`);
        if (f.stage === 'OVERDUE_30') lines.push('The payment is now thirty or more days late. Please pay the amount, or write to us when you will pay it.');
        else lines.push('Please pay the amount as soon as you can.');
    }
    if (f.original) lines.push(`The invoice is for ${enAmount(f.original.amountMinor, f.original.currency)}. The amount above is in euro at the rate on the invoice.`);
    if (f.charges) {
        const c = f.charges;
        lines.push([
            `Under article 309a of the Bulgarian Commerce Act we also ask for late interest of ${enAmount(c.interestMinor, 'EUR')} for ${c.days} ${c.days === 1 ? 'day' : 'days'}, from ${enDay(c.fromDay)} to ${enDay(c.toDay)}.`,
            `We also ask for collection costs of ${enAmount(c.costMinor, 'EUR')}.`,
            ...(c.daysLeftOut > 0 ? ['The days before 1 January 2026 are not in the interest.'] : []),
            `In total: ${enAmount(f.owedMinor + c.interestMinor + c.costMinor, 'EUR')}.`,
        ].join(' '));
    }
    lines.push('If you have already paid, please ignore this letter.', f.issuerName);
    return { subject: `${f.stage === 'DUE_SOON' ? 'Payment due soon' : 'Payment overdue'}: ${doc}`, body: lines.join('\n\n') };
}

/** A reminder's text in both languages. The law's charges never go in before the payment is late. */
export function reminderText(facts: ReminderFacts): { bg: ReminderText; en: ReminderText } {
    const f = facts.stage === 'DUE_SOON' ? { ...facts, charges: null } : facts;
    return { bg: bulgarian(f), en: english(f) };
}
