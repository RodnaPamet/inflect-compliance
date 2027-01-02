/**
 * What official files state about an employer beside its name and ЕИК
 * (Inflect Business P32). Client-safe: the form and the usecase ask one rule.
 *
 * The lengths are НОИ's own (Pril9.xsd, Pril10.xsd), the stricter of the two
 * authorities. Nothing is cut to fit.
 */

/** НОИ's territorial offices, by the number its files use. */
export const NOI_OFFICES = [
    'Благоевград', 'Бургас', 'Варна', 'Велико Търново', 'Видин', 'Враца', 'Габрово', 'Кърджали', 'Кюстендил', 'Ловеч', 'Монтана', 'Пазарджик', 'Перник', 'Плевен',
    'Пловдив', 'Разград', 'Русе', 'Силистра', 'Сливен', 'Смолян', 'София', 'София област', 'Ст.Загора', 'Добрич', 'Търговище', 'Хасково', 'Шумен', 'Ямбол',
] as const;

export interface EmployerFilingDetails {
    readonly region: string;
    readonly municipality: string;
    readonly city: string;
    readonly postCode: string;
    readonly street: string;
    readonly phone: string;
    readonly email: string;
    /** 1 to 28, or null while nobody files with НОИ. */
    readonly noiOffice: number | null;
    /** Who signs for the employer on a certificate. */
    readonly representative: {
        readonly firstName: string;
        readonly middleName: string;
        readonly familyName: string;
        readonly position: string;
    };
}

export const EMPTY_EMPLOYER_FILING: EmployerFilingDetails = {
    region: '', municipality: '', city: '', postCode: '', street: '', phone: '', email: '', noiOffice: null,
    representative: { firstName: '', middleName: '', familyName: '', position: '' },
};

const TEXT_MAX = { region: 30, municipality: 30, city: 50, postCode: 4, street: 100, phone: 20, email: 50 } as const;
const PERSON_MAX = { firstName: 21, middleName: 21, familyName: 42, position: 100 } as const;
export type EmployerField = keyof typeof TEXT_MAX | keyof typeof PERSON_MAX | 'noiOffice';
export const EMPLOYER_FIELD_MAX: Readonly<Record<keyof typeof TEXT_MAX | keyof typeof PERSON_MAX, number>> = { ...TEXT_MAX, ...PERSON_MAX };

/** НОИ takes no Latin letter in an address or a name. */
export const CYRILLIC_TEXT = /^[\p{Script=Cyrillic}\d\s"'’„“”.,:;№()/&+-]*$/u;
export const CYRILLIC_NAME = /^[\p{Script=Cyrillic}][\p{Script=Cyrillic} .'’-]*$/u;

/** The fields that cannot stand as they are written. An empty one is only missing: each file says what it needs. */
export function wrongEmployerFields(d: EmployerFilingDetails): EmployerField[] {
    const wrong: EmployerField[] = [];
    for (const k of Object.keys(TEXT_MAX) as (keyof typeof TEXT_MAX)[]) {
        const cyrillic = k === 'region' || k === 'municipality' || k === 'city' || k === 'street';
        if (d[k].length > TEXT_MAX[k] || (cyrillic && !CYRILLIC_TEXT.test(d[k]))) wrong.push(k);
    }
    if (d.postCode !== '' && !/^\d{4}$/.test(d.postCode)) wrong.push('postCode');
    if (d.phone !== '' && !/^\+?[\d ()/-]{5,}$/.test(d.phone)) wrong.push('phone');
    if (d.email !== '' && !/^[^\s@,"]+@[^\s@,"]+\.[^\s@,"]+$/.test(d.email)) wrong.push('email');
    if (d.noiOffice !== null && !(Number.isInteger(d.noiOffice) && d.noiOffice >= 1 && d.noiOffice <= NOI_OFFICES.length)) wrong.push('noiOffice');
    for (const k of Object.keys(PERSON_MAX) as (keyof typeof PERSON_MAX)[]) {
        const text = d.representative[k];
        if (text.length > PERSON_MAX[k] || (text !== '' && !(k === 'position' ? CYRILLIC_TEXT : CYRILLIC_NAME).test(text))) wrong.push(k);
    }
    return [...new Set(wrong)];
}
