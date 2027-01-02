/**
 * The words a document gives as its ground for charging no VAT (ЗДДС чл. 114
 * ал. 1 т. 12), in Bulgarian and English. Client-safe.
 *
 * A document keeps the ground's code; these words are its reading. They are
 * not an accountant's: which wording to print is one of the questions put to
 * the company's own.
 */
import type { ErpVatGround } from './pricing';

export interface GroundText {
    readonly bg: string;
    readonly en: string;
}

const exempt = (article: string): GroundText => ({
    bg: `Освободена доставка, чл. ${article} от ЗДДС`,
    en: `Exempt supply, Art. ${article} of the Bulgarian VAT Act`,
});

/** The words in use now, for a list to choose from. A document takes its own through `groundTextOn`. */
export const ERP_GROUND_TEXT: Readonly<Record<ErpVatGround, GroundText>> = {
    // The customer owes the tax, so the Act asks for these exact words.
    SERVICE_TO_EU: {
        bg: 'обратно начисляване, чл. 21, ал. 2 от ЗДДС',
        en: 'reverse charge, Art. 21(2) of the Bulgarian VAT Act; Art. 44 and Art. 196 of Directive 2006/112/EC',
    },
    // ППЗДДС чл. 79 ал. 2 т. 3 asks for them on every service under чл. 21 ал. 2, a customer outside the EU included.
    SERVICE_OUTSIDE_EU: {
        bg: 'обратно начисляване, чл. 21, ал. 2 от ЗДДС, място на изпълнение извън територията на страната',
        en: 'reverse charge, Art. 21(2) of the Bulgarian VAT Act; place of supply outside Bulgaria',
    },
    NOT_REGISTERED: {
        bg: 'доставчикът не е регистриран по ЗДДС, чл. 113, ал. 9 от ЗДДС',
        en: 'the supplier is not registered for VAT, Art. 113(9) of the Bulgarian VAT Act',
    },
    EXEMPT_39: exempt('39'), EXEMPT_40: exempt('40'), EXEMPT_41: exempt('41'), EXEMPT_42: exempt('42'),
    EXEMPT_43: exempt('43'), EXEMPT_44: exempt('44'), EXEMPT_45: exempt('45'), EXEMPT_46: exempt('46'),
    EXEMPT_47: exempt('47'), EXEMPT_48: exempt('48'), EXEMPT_49: exempt('49'), EXEMPT_50: exempt('50'),
};

/** The first issue day on which a service outside the EU is printed with the reverse charge words. */
export const REVERSE_CHARGE_ABROAD_FROM = '2027-01-06';

/** What such a document said before. */
const SERVICE_OUTSIDE_EU_BEFORE: GroundText = {
    bg: 'място на изпълнение извън територията на страната, чл. 21, ал. 2 от ЗДДС',
    en: 'place of supply outside Bulgaria, Art. 21(2) of the Bulgarian VAT Act',
};

/**
 * The words on a document issued on that day. A document is rendered again and
 * compared with the hash it was issued under, so an issued one must keep its
 * words: change them only from a later day, never in `ERP_GROUND_TEXT` alone.
 */
export const groundTextOn = (ground: ErpVatGround, issueDay: string): GroundText =>
    ground === 'SERVICE_OUTSIDE_EU' && issueDay < REVERSE_CHARGE_ABROAD_FROM ? SERVICE_OUTSIDE_EU_BEFORE : ERP_GROUND_TEXT[ground];
