/**
 * The control sheet of a certificate (Inflect Business P24.2): what a person
 * types into НОИ's own form, item by item, or checks НОИ's file against.
 * The file itself is `lib/erp/official/noi-certificates`.
 *
 * Client-safe and pure; the caller turns the rows into CSV.
 *
 * @module lib/erp/benefits/sheet
 */
import type { ApplicationForm, RecordCode, ServiceState, SickReason } from './contract';
import type { CertificatePayload, CountedLeave, ServiceAsked } from './certificates';
import { CAPACITY_WORDS, CHANGE_WORDS, LEAVE_WORDS, type SheetLocale, type Words } from './noi-words';

export interface SheetRow {
    /** The item on the paper form, or an empty string. */
    readonly item: string;
    readonly label: string;
    readonly value: string;
}

const w = (bg: string, en: string): Words => ({ bg, en });

const REASON: Readonly<Record<SickReason, Words>> = {
    GENERAL_SICKNESS: w('общо заболяване', 'general sickness'),
    WORK_ACCIDENT: w('трудова злополука', 'accident at work'),
    OCCUPATIONAL_DISEASE: w('професионална болест', 'occupational disease'),
    CARE_OF_RELATIVE: w('гледане на болен член от семейството', 'care of a sick relative'),
    QUARANTINE: w('карантина', 'quarantine'),
};
const RECORD: Readonly<Record<RecordCode, Words>> = {
    PRESENT: w('представяне', 'presentation'),
    CORRECT: w('корекция (цялото удостоверение)', 'correction (the whole certificate)'),
    DELETE: w('заличаване', 'deletion'),
};
const STATE: Readonly<Record<ServiceState, Words>> = {
    MET: w('има', 'has it'),
    NOT_MET: w('няма', 'does not have it'),
    NOT_REQUIRED: w('не се изисква', 'not required'),
};
const FORM: Readonly<Record<ApplicationForm, string>> = {
    ANNEX_2: '2', ANNEX_2A: '2а', ANNEX_3: '3', ANNEX_4: '4', ANNEX_5: '5', ANNEX_5A: '5а', ANNEX_6: '6', ANNEX_7: '7', ANNEX_7A: '7а', ANNEX_8: '8',
};

/** A day as people here write it; nothing for no day. */
const day = (value: string | null): string => (value === null ? '' : value.split('-').reverse().join('.'));

export function sheetRows(payload: CertificatePayload, record: RecordCode, locale: SheetLocale): SheetRow[] {
    const rows: SheetRow[] = [];
    const add = (item: string, label: Words, value: string | number | null): void => {
        rows.push({ item, label: label[locale], value: value === null ? '' : String(value) });
    };
    const yes = (value: boolean): string => (value ? w('да', 'yes') : w('не', 'no'))[locale];
    const service = (s: ServiceAsked): string =>
        STATE[s.state][locale] + (s.reachedOn === null ? '' : `, ${w('навършен на', 'reached on')[locale]} ${day(s.reachedOn)}`);
    const leave = (l: CountedLeave | null): string | null => l && `${day(l.from)} - ${day(l.to)}, ${l.orderNumber} / ${day(l.orderedOn)}`;
    const p = payload.person;

    add('', w('Удостоверение', 'Certificate'), payload.annex === 'ANNEX_9' ? w('Приложение № 9', 'Annex 9')[locale] : w('Приложение № 10', 'Annex 10')[locale]);
    add('', w('Вид на записа', 'Record'), RECORD[record][locale]);
    add('', w('Осигурител', 'Employer'), payload.employer.title);
    add('', w('ЕИК', 'Company number'), payload.employer.taxpayerId);
    add('', w('Име на лицето', "Person's name"), p.fullName);
    add('', w('ЕГН / ЛНЧ / служебен номер', 'Personal identifier'), p.identifier);
    add('', w('Адрес', 'Address'), p.address);
    add('', w('Пощенски код', 'Postcode'), p.postcode);
    add('', w('Населено място', 'Town or village'), p.city);
    add('', w('Община', 'Municipality'), p.municipality);
    add('', w('Област', 'District'), p.district);
    add('', w('Телефон', 'Telephone'), p.phone);
    add('', w('Електронна поща', 'Email'), p.contactEmail);

    if (payload.annex === 'ANNEX_9') {
        const n = payload.note;
        add('', w('Болничен лист №', 'Sick note number'), n.number);
        add('', w('Издаден на', 'Issued on'), day(n.issuedOn));
        add('', w('Отпуск от', 'Leave from'), day(n.from));
        add('', w('Отпуск до', 'Leave to'), day(n.to));
        add('', w('Причина', 'Reason'), REASON[n.reason][locale]);
        add('', w('Първичен или продължение', 'First or continuation'), n.continuation === 'FIRST' ? w('първичен', 'first')[locale] : w('продължение', 'continuation')[locale]);
    } else {
        const a = payload.application;
        add('', w('Заявление', 'Application'), `${w('Приложение №', 'Annex')[locale]} ${FORM[a.form]}`);
        add('', w('Качество на лицето', "Person's capacity"), CAPACITY_WORDS[a.capacity][locale]);
        add('', w('Считано от', 'Starting on'), day(a.from));
        for (const c of payload.children) {
            add('', w('Име на детето', "Child's name"), c.fullName);
            add('', w('Дата на раждане', 'Date of birth'), day(c.bornOn));
            add('', w('ЕГН / ЛНЧ на детето', "Child's identifier"), c.identifier);
            if (c.birthCertificate) add('', w('Акт за раждане', 'Birth certificate'), `${c.birthCertificate.number} / ${day(c.birthCertificate.issuedOn)}`);
            if (c.mother) add('', w('Майка', 'Mother'), `${c.mother.fullName} ${c.mother.identifier ?? ''}`.trim());
            if (c.father) add('', w('Баща', 'Father'), `${c.father.fullName} ${c.father.identifier ?? ''}`.trim());
        }
        if (a.dischargedOn) add('', w('Изписано от болницата на', 'Left the hospital on'), day(a.dischargedOn));
        if (a.adoption) add('', w('Предадено за осиновяване / решение на съда', 'Handed over / court decision'), `${day(a.adoption.handedOverOn)} / ${day(a.adoption.courtOn)}`);
        add('1', w('Основание за отпуска', 'Basis of the leave'), a.leaveReason === null ? null : LEAVE_WORDS[a.leaveReason][locale]);
        add('1', w('Отпуск от', 'Leave from'), day(a.from));
        add('1', w('Отпуск до', 'Leave to'), day(a.to));
        add('1', w('Заповед за отпуска', 'Leave order'), a.leaveOrder === null ? null : `${a.leaveOrder.number} / ${day(a.leaveOrder.signedOn)}`);
    }

    const nine = payload.annex === 'ANNEX_9';
    const contract = payload.contract.basis === 'OPEN_ENDED' ? w('безсрочен', 'open-ended') : w('срочен', 'fixed-term');
    add(nine ? '1' : '2', w('Осигурено лице към датата', 'Insured on the day'), yes(payload.insuredThatDay));
    add(nine ? '1.1' : '2', w('Трудов договор', 'Contract'), contract[locale] + (payload.contract.endsOn === null ? '' : `, ${w('до', 'until')[locale]} ${day(payload.contract.endsOn)}`));
    if (nine || payload.sixMonths.state !== 'NOT_REQUIRED') add(nine ? '2' : '3', w('Шест месеца осигурителен стаж', 'Six months of insured service'), service(payload.sixMonths));
    if (nine || payload.twelveMonths.state !== 'NOT_REQUIRED') add('3', w('Дванадесет месеца осигурителен стаж', 'Twelve months of insured service'), service(payload.twelveMonths));
    add('4', w('Код за вид осигурен', 'Code of insured person'), payload.insuredCode);
    add('5', w('Брой правоотношения при осигурителя', 'Employments with this employer'), payload.relationships);
    add('6', w('Пореден номер на правоотношението', 'Number of this employment'), payload.serial);
    add('7', w('Прекратено правоотношение от', 'Employment ended from'), day(payload.endedFrom));
    add('8', w('Прекъснато осигуряване от', 'Insurance interrupted from'), day(payload.interruptedFrom));
    for (const l of payload.lines) {
        const counted = l.hours === null ? `${l.workingDays} ${w('работни дни', 'working days')[locale]}` : `${l.hours} ${w('работни часа', 'working hours')[locale]}`;
        const daily = l.dailyHours === null ? '' : `; ${w('дневно работно време', 'daily working time')[locale]} ${l.dailyHours} ${w('ч.', 'h')[locale]}`;
        add(nine ? '9' : '', w('Период', 'Period'), `${day(l.from)} - ${day(l.to)}: ${counted}${daily}`);
    }
    if (payload.annex === 'ANNEX_9') {
        add('12', w('Ползван платен отпуск', 'Paid leave taken'), leave(payload.paidLeave));
    } else {
        add('9', w('Дневно работно време в часове', 'Daily working time in hours'), payload.dailyHours);
    }
    add(nine ? '21' : '10', w('Други обстоятелства', 'Other circumstances'), payload.otherCircumstances);
    add(nine ? '22' : '11', w('Входящ номер при осигурителя', "Employer's log number"), payload.received.logNumber);
    add(nine ? '22' : '11', w('Представен на осигурителя на', 'Handed to the employer on'), day(payload.received.presentedOn));
    const account = nine ? '23' : '12';
    if (payload.account) {
        add(account, w('IBAN', 'IBAN'), payload.account.iban);
        add(account, w('BIC', 'BIC'), payload.account.bic);
        add(account, w('Банка', 'Bank'), payload.account.bank);
    } else {
        add(account, w('Платежна сметка', 'Account'), w('вече е заявена', 'already declared')[locale]);
    }
    const change = payload.change;
    if (change) {
        for (const kind of change.kinds) add('II', CHANGE_WORDS[kind], yes(true));
        if (change.diedOn) add('II', w('Дата на смъртта', 'Day of death'), day(change.diedOn));
        if (change.since) add('II', w('Промяната е от', 'The change counts from'), day(change.since));
        if (change.paidLeave) add('II', w('Ползван платен отпуск', 'Paid leave taken'), leave(change.paidLeave));
        if (change.otherText) add('II', w('Друго обстоятелство', 'Another change'), change.otherText);
        if (change.received) add('II', w('Декларация при осигурителя', "Declaration in the employer's log"), `${change.received.logNumber} / ${day(change.received.presentedOn)}`);
        if (change.account) add('II', w('Нов IBAN', 'New IBAN'), change.account.iban);
    }
    return rows;
}
