/**
 * The short code lists of the SAF-T file (Annex 2 nomenclatures, read
 * 2026-12-22). Data, not rules. The long lists have files of their own.
 */

const COUNTRY_TEXT =
    'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH ' +
    'CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN ' +
    'GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI ' +
    'LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM ' +
    'PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD ' +
    'TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW XI XK EL ';

export const SAFT_COUNTRIES: ReadonlySet<string> = new Set(COUNTRY_TEXT.trim().split(/\s+/));

/** The member states whose VAT numbers VIES answers for, Bulgaria apart. */
export const SAFT_EU_COUNTRIES: ReadonlySet<string> = new Set(
    'AT BE CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK'.split(' '),
);

/** Document types a book of ours issues or receives. */
export const SAFT_INVOICE_TYPES = ['01', '02', '03', '07', '09'] as const;
export type SaftInvoiceType = (typeof SAFT_INVOICE_TYPES)[number];

/** How money moved: the method and the mechanism the file names together. */
export const SAFT_PAYMENT_WAYS = {
    CASH: { method: '01', mechanism: '10' },
    SET_OFF: { method: '02', mechanism: '97' },
    BANK: { method: '03', mechanism: '42' },
} as const;
export type SaftPaymentWay = keyof typeof SAFT_PAYMENT_WAYS;

export const SAFT_VAT_REGISTRATION_TYPE = { registered: '100010', otherTaxable: '100020', notTaxable: '100030' } as const;

/** Kinds of asset movement in the annual file. */
export const SAFT_ASSET_MOVEMENTS = { ACQUISITION: '10', SALE: '20', DEPRECIATION: '30', SCRAP: '50', IMPAIRMENT: '100', OTHER: '130' } as const;

export const SAFT_VALUATION_CLASSES = ['Материални', 'Нематериални', 'Финансови'] as const;
export type SaftValuationClass = (typeof SAFT_VALUATION_CLASSES)[number];

/** Tax depreciation categories: I to VII of ЗКПО чл. 55, and 0 for an asset with none. */
export const SAFT_TAX_CATEGORIES = ['0', '1', '2', '3', '4', '5', '6', '7'] as const;

/** The unit of a line whose document states none: one piece. */
export const SAFT_PIECE = 'H87';

export const SERVICE_COMMODITY_CODE = '00000000';
export const NO_COMMODITY_CODE = '0';

/** Bulgaria's 28 areas (ISO 3166-2). */
export const SAFT_AREAS: Readonly<Record<string, string>> = {
    'BG-01': 'Благоевград', 'BG-02': 'Бургас', 'BG-08': 'Добрич', 'BG-07': 'Габрово', 'BG-26': 'Хасково',
    'BG-09': 'Кърджали', 'BG-10': 'Кюстендил', 'BG-11': 'Ловеч', 'BG-12': 'Монтана', 'BG-13': 'Пазарджик',
    'BG-14': 'Перник', 'BG-15': 'Плевен', 'BG-16': 'Пловдив', 'BG-17': 'Разград', 'BG-18': 'Русе',
    'BG-27': 'Шумен', 'BG-19': 'Силистра', 'BG-20': 'Сливен', 'BG-21': 'Смолян', 'BG-23': 'Софийска област',
    'BG-22': 'София', 'BG-24': 'Стара Загора', 'BG-25': 'Търговище', 'BG-03': 'Варна', 'BG-04': 'Велико Търново',
    'BG-05': 'Видин', 'BG-06': 'Враца', 'BG-28': 'Ямбол',
};

/** Kinds of stock movement, for the file on demand. */
export const SAFT_STOCK_MOVEMENTS: Readonly<Record<string, string>> = {
    '10': 'Покупка', '20': 'Материални запаси от производство /продукция/', '30': 'Продажба', '40': 'Връщане на продадени продукти', '50': 'Връщане на закупени продукти',
    '60': 'Получени отстъпки в натура', '65': 'Предоставени отстъпки в натура', '70': 'Материални запаси за производство', '80': 'Вътрешен трансфер',
    '90': 'Последващи разходи, капитализирани в стойността на стоките', '100': 'Положителна ценова разлика', '101': 'Отрицателна ценова разлика',
    '110': 'Положителна корекция от инвентаризацията', '120': 'Отрицателна корекция от инвентаризацията', '130': 'Увеличение от преоценка на материалните запаси',
    '140': 'Намаление от преоценка на материалните запаси', '150': 'Безвъзмездно предоставени материални запаси', '160': 'Брак на материални запаси',
    '170': 'Материални запаси с изтекъл срок на годност', '180': 'Други движения на материални запаси',
};
export const SAFT_STOCK_KINDS = ['10', '20', '30', '40', '50'] as const;
