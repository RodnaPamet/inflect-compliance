/**
 * CRM campaign messages (Inflect Business P09.2). Pure, and safe in a browser:
 * the campaign pages preview with the same functions the server sends with.
 *
 * A campaign's message is written in both languages, Bulgarian and English:
 * a one-line subject and a plain-text body each. It may name the closed set
 * of merge fields below, written `{{name}}`, and a personal field may carry a
 * fallback for a person who has no value, written `{{first_name|there}}`.
 * Anything else between double braces, an unmatched brace pair or a link in a
 * subject is refused; so is a body without the unsubscribe link, a form link
 * with no form named, and a form or review page named but never linked.
 *
 * The set is versioned (`CRM_CAMPAIGN_MERGE_VERSION`): a revision records the
 * version its texts were checked against, and a new field is a new version,
 * never a new meaning for an old one.
 */

export const CRM_CAMPAIGN_MERGE_VERSION = 'crm-campaign-merge/1';

export const CRM_CAMPAIGN_LANGUAGES = ['bg', 'en'] as const;
export type CrmCampaignLanguage = (typeof CRM_CAMPAIGN_LANGUAGES)[number];

/** Fields about the person, allowed anywhere and with a fallback. */
export const CRM_CAMPAIGN_PERSON_FIELDS = ['first_name', 'full_name', 'account_name'] as const;
/** Links, allowed only in a body, never with a fallback. */
export const CRM_CAMPAIGN_LINK_FIELDS = ['unsubscribe_link', 'form_link', 'review_link'] as const;
export const CRM_CAMPAIGN_MERGE_FIELDS = [...CRM_CAMPAIGN_PERSON_FIELDS, ...CRM_CAMPAIGN_LINK_FIELDS] as const;
export type CrmCampaignMergeField = (typeof CRM_CAMPAIGN_MERGE_FIELDS)[number];

export const CRM_CAMPAIGN_SUBJECT_MAX = 200;
export const CRM_CAMPAIGN_BODY_MAX = 20_000;
export const CRM_CAMPAIGN_FALLBACK_MAX = 60;
export const CRM_CAMPAIGN_PAGE_URL_MAX = 500;

/** The texts of one revision, as a marketer writes them. */
export interface CrmCampaignTexts {
    subjectBg: string;
    subjectEn: string;
    bodyBg: string;
    bodyEn: string;
}

export type CrmCampaignTextPart = keyof CrmCampaignTexts;

export type CrmCampaignTemplateProblemReason =
    | 'EMPTY'
    | 'TOO_LONG'
    | 'SUBJECT_LINE_BREAK'
    | 'UNBALANCED_BRACES'
    | 'MERGE_FIELD_UNKNOWN'
    | 'LINK_IN_SUBJECT'
    | 'LINK_FALLBACK'
    | 'UNSUBSCRIBE_REQUIRED'
    | 'FORM_LINK_WITHOUT_FORM'
    | 'REVIEW_LINK_WITHOUT_PAGE'
    | 'FORM_NOT_LINKED'
    | 'REVIEW_NOT_LINKED';

export interface CrmCampaignTemplateProblem {
    part: CrmCampaignTextPart;
    reason: CrmCampaignTemplateProblemReason;
    /** The field the problem is about, when there is one. */
    field?: string;
}

const PARTS: readonly CrmCampaignTextPart[] = ['subjectBg', 'subjectEn', 'bodyBg', 'bodyEn'];
const TOKEN = /\{\{\s*([^{}|\r\n]*?)\s*(?:\|([^{}\r\n]*))?\}\}/g;

interface Token {
    field: string;
    fallback: string | null;
}

/** The tokens of a text, or null when its braces do not pair up. */
function tokensOf(text: string): Token[] | null {
    const tokens: Token[] = [];
    const rest = text.replace(TOKEN, (_whole, field: string, fallback: string | undefined) => {
        tokens.push({ field, fallback: fallback === undefined ? null : fallback });
        return '';
    });
    if (rest.includes('{{') || rest.includes('}}')) return null;
    return tokens;
}

function isPersonField(field: string): boolean {
    return (CRM_CAMPAIGN_PERSON_FIELDS as readonly string[]).includes(field);
}

function isLinkField(field: string): boolean {
    return (CRM_CAMPAIGN_LINK_FIELDS as readonly string[]).includes(field);
}

/**
 * Every problem with a revision's texts, in the order the parts are written,
 * or an empty list. `hasForm` and `hasReview` say whether the revision names a
 * form page and a review page.
 */
export function checkCampaignTexts(
    texts: CrmCampaignTexts,
    links: { hasForm: boolean; hasReview: boolean },
): CrmCampaignTemplateProblem[] {
    const problems: CrmCampaignTemplateProblem[] = [];
    const used = { form: false, review: false };
    for (const part of PARTS) {
        const text = texts[part];
        const isSubject = part.startsWith('subject');
        const max = isSubject ? CRM_CAMPAIGN_SUBJECT_MAX : CRM_CAMPAIGN_BODY_MAX;
        if (text.trim().length === 0) {
            problems.push({ part, reason: 'EMPTY' });
            continue;
        }
        if (text.length > max) problems.push({ part, reason: 'TOO_LONG' });
        if (isSubject && /[\r\n]/.test(text)) problems.push({ part, reason: 'SUBJECT_LINE_BREAK' });
        const tokens = tokensOf(text);
        if (!tokens) {
            problems.push({ part, reason: 'UNBALANCED_BRACES' });
            continue;
        }
        let unsubscribe = false;
        for (const t of tokens) {
            if (!isPersonField(t.field) && !isLinkField(t.field)) {
                problems.push({ part, reason: 'MERGE_FIELD_UNKNOWN', field: t.field.slice(0, 40) });
                continue;
            }
            if (isLinkField(t.field)) {
                if (isSubject) problems.push({ part, reason: 'LINK_IN_SUBJECT', field: t.field });
                if (t.fallback !== null) problems.push({ part, reason: 'LINK_FALLBACK', field: t.field });
            } else if (t.fallback !== null && t.fallback.length > CRM_CAMPAIGN_FALLBACK_MAX) {
                problems.push({ part, reason: 'TOO_LONG', field: t.field });
            }
            if (t.field === 'unsubscribe_link') unsubscribe = true;
            if (t.field === 'form_link') {
                used.form = true;
                if (!links.hasForm) problems.push({ part, reason: 'FORM_LINK_WITHOUT_FORM', field: t.field });
            }
            if (t.field === 'review_link') {
                used.review = true;
                if (!links.hasReview) problems.push({ part, reason: 'REVIEW_LINK_WITHOUT_PAGE', field: t.field });
            }
        }
        if (!isSubject && !unsubscribe) problems.push({ part, reason: 'UNSUBSCRIBE_REQUIRED', field: 'unsubscribe_link' });
    }
    if (links.hasForm && !used.form) problems.push({ part: 'bodyBg', reason: 'FORM_NOT_LINKED', field: 'form_link' });
    if (links.hasReview && !used.review) problems.push({ part: 'bodyBg', reason: 'REVIEW_NOT_LINKED', field: 'review_link' });
    return problems;
}

/** The values a message is written with. A missing personal value takes the token's fallback, or nothing. */
export interface CrmCampaignMergeValues {
    first_name: string | null;
    full_name: string | null;
    account_name: string | null;
    unsubscribe_link: string;
    form_link: string | null;
    review_link: string | null;
}

export interface CrmCampaignMessage {
    subject: string;
    body: string;
}

/** The person's first name: the first word of their full name, or null. */
export function firstNameOf(fullName: string | null | undefined): string | null {
    const word = (fullName ?? '').trim().split(/\s+/)[0] ?? '';
    return word.length > 0 ? word : null;
}

function fill(text: string, values: CrmCampaignMergeValues): string {
    return text.replace(TOKEN, (_whole, field: string, fallback: string | undefined) => {
        const value = (values as unknown as Record<string, string | null | undefined>)[field];
        if (typeof value === 'string' && value.length > 0) return value;
        return fallback ?? '';
    });
}

/**
 * One language of a revision, written for one person. The texts are assumed
 * to have passed `checkCampaignTexts`; a subject is kept on one line whatever
 * a value holds.
 */
export function renderCampaignMessage(
    texts: CrmCampaignTexts,
    language: CrmCampaignLanguage,
    values: CrmCampaignMergeValues,
): CrmCampaignMessage {
    const subject = language === 'bg' ? texts.subjectBg : texts.subjectEn;
    const body = language === 'bg' ? texts.bodyBg : texts.bodyEn;
    return {
        subject: fill(subject, values).replace(/[\r\n]+/g, ' ').trim(),
        body: fill(body, values),
    };
}

/** The example person a preview and a test send are written for: never a real one. */
export const CRM_CAMPAIGN_SAMPLE: Record<CrmCampaignLanguage, Pick<CrmCampaignMergeValues, 'first_name' | 'full_name' | 'account_name'>> = {
    bg: { first_name: 'Мария', full_name: 'Мария Иванова', account_name: 'Пример ООД' },
    en: { first_name: 'Maria', full_name: 'Maria Ivanova', account_name: 'Example Ltd' },
};

/** The unsubscribe address a preview and a test send carry: a reserved name that reaches nobody. */
export const CRM_CAMPAIGN_PREVIEW_UNSUBSCRIBE = 'https://unsubscribe.invalid/preview';

/** A message's unsubscribe address at the simulated sink: a reserved name that reaches nobody. */
export function unsubscribeLinkFor(deliveryKey: string): string {
    return `https://unsubscribe.invalid/${deliveryKey}`;
}

/** The sample values for a language, with a revision's links. */
export function sampleValuesFor(
    language: CrmCampaignLanguage,
    links: { formPageUrl: string | null; reviewPageUrl: string | null },
): CrmCampaignMergeValues {
    return {
        ...CRM_CAMPAIGN_SAMPLE[language],
        unsubscribe_link: CRM_CAMPAIGN_PREVIEW_UNSUBSCRIBE,
        form_link: links.formPageUrl,
        review_link: links.reviewPageUrl,
    };
}

/**
 * A page a message links to, or null when it is not one: an https address
 * with a host, no user name or password, at most 500 characters.
 */
export function campaignPageUrlOf(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const v = value.trim();
    if (v.length === 0 || v.length > CRM_CAMPAIGN_PAGE_URL_MAX || /\s/.test(v)) return null;
    let url: URL;
    try {
        url = new URL(v);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
    return v;
}
