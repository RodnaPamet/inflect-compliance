/**
 * Infleqt Audit 4UH (#6460, owner decision 170): one word for one thing, on
 * every surface that shows an evidence request, in both languages.
 *
 * In Bulgarian the list said "Поискано от" of the people ASKED while the
 * request page said it of the people ASKING, and "Изпратено" was a request the
 * client had submitted on one screen and one the auditor had sent on another.
 * No other check can see that: every key existed and every value was
 * Bulgarian. So the terms are one table here, and each place that shows one is
 * held to it: the list, the request page, the client's pages, the dashboards,
 * the spreadsheet, the bells and the emails.
 */
jest.mock('@/env', () => ({ env: { APP_URL: 'https://app.example.test/' } }));

import { emailWording } from '@/app-layer/notifications/email-wording';
import {
    buildClientRequestDigestEmail,
    buildEvidenceRequestDueEmail,
    buildEvidenceRequestReturnedEmail,
    buildEvidenceRequestsOpenedEmail,
} from '@/app-layer/notifications/templates';
import { requestExportWording } from '@/lib/audit-evidence-requests/export-wording';

import enMessages from '../../messages/en.json';
import bgMessages from '../../messages/bg.json';
import { BG_ERROR_SENTENCES as errorsBg } from '../../src/data/error-i18n/bg';
import { collectErrorSources } from '../../scripts/error-i18n/sources';
import { repoRelativeFiles } from '../helpers/repo-files';

const LOCALES = ['en', 'bg'] as const;
type Lang = (typeof LOCALES)[number];
type Term = Readonly<Record<Lang, string>>;

/** What an evidence request is called, and its two sides. */
const REQUEST: Term = { en: 'request', bg: 'заявка' };
const REQUESTS: Term = { en: 'requests', bg: 'заявки' };
const ASKED_BY: Term = { en: 'Asked by', bg: 'Поискана от' };
const ASKED_OF: Term = { en: 'Asked of', bg: 'Отправена към' };
const OVERDUE: Term = { en: 'Overdue', bg: 'Просрочена' };

/** Each status as a badge, and as a group of requests is described by it. */
const STATUS = {
    DRAFT: { en: 'Draft', bg: 'Чернова' },
    OPEN: { en: 'Open', bg: 'Изпратена' },
    SUBMITTED: { en: 'Submitted', bg: 'Подадена' },
    RETURNED: { en: 'Returned', bg: 'Върната' },
    ACCEPTED: { en: 'Accepted', bg: 'Приета' },
    CANCELLED: { en: 'Cancelled', bg: 'Отменена' },
} as const satisfies Record<string, Term>;
const MANY = {
    OPEN: { en: 'Open', bg: 'Изпратени' },
    SUBMITTED: { en: 'Submitted', bg: 'Подадени' },
    RETURNED: { en: 'returned', bg: 'върнати' },
} as const satisfies Record<string, Term>;

/**
 * Each step of a request's history. In Bulgarian a step IS the status it leads
 * to: "Изпратена" is always the auditor's act and "Подадена" always the
 * client's. English says "Sent" for the act that makes a request "Open".
 */
const STEP = {
    CREATED: { en: 'Created', bg: 'Създадена' },
    OPENED: { en: 'Sent', bg: STATUS.OPEN.bg },
    SUBMITTED: STATUS.SUBMITTED,
    ACCEPTED: STATUS.ACCEPTED,
    RETURNED: STATUS.RETURNED,
    CANCELLED: STATUS.CANCELLED,
} as const satisfies Record<string, Term>;

/** The noun, in any of its forms: заявка, заявката, заявки, заявките. */
const NOUN: Readonly<Record<Lang, RegExp>> = { en: /\brequests?\b/i, bg: /(?<!\p{L})заявк/iu };

/**
 * "искане" in any form, at the start of a word: "Поискана от" is the agreed
 * phrase, and "изискване" is a requirement.
 */
const OLD_WORD = /(?<!\p{L})искан/iu;

const MESSAGES: Record<Lang, unknown> = { en: enMessages, bg: bgMessages };

/** The message at a dotted path. */
function msg(lang: Lang, path: string): string {
    let node: unknown = MESSAGES[lang];
    for (const part of path.split('.')) node = (node as Record<string, unknown> | undefined)?.[part];
    if (typeof node !== 'string') throw new Error(`no message at ${lang} ${path}`);
    return node;
}

/** Every message, with its path. */
function leaves(node: unknown, path = ''): Array<[string, string]> {
    if (typeof node === 'string') return [[path, node]];
    if (node === null || typeof node !== 'object') return [];
    return Object.entries(node).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
}

/** The whole word or phrase, whatever its case. */
const says = (text: string, phrase: string) =>
    new RegExp(`(?<!\\p{L})${phrase}(?!\\p{L})`, 'iu').test(text);

/** The place's text must BE the term. */
const IS: ReadonlyArray<readonly [string, Term]> = [
    // What it is called
    ['audits.evidenceRequests.colRequest', REQUEST],
    ['audits.evidenceRequests.panel.new', REQUEST],
    ['clientRequests.colRequest', REQUEST],
    ['clientRequests.resourceSingular', REQUEST],
    ['clientRequests.resourcePlural', REQUESTS],
    ['clientArea.requests', REQUESTS],
    ['requestPage.fact.request', REQUEST],
    ['auditDashboard.kpi.total', REQUESTS],
    // The two sides
    ['requestPage.fact.askedBy', ASKED_BY],
    ['requestPage.fact.askedOf', ASKED_OF],
    ['audits.evidenceRequests.colRequestees', ASKED_OF],
    ['clientRequests.colAskedOf', ASKED_OF],
    // Late
    ['audits.evidenceRequests.overdue', OVERDUE],
    ['clientRequests.overdue', OVERDUE],
    ['clientDashboard.overdue', OVERDUE],
    // The statuses, as the auditor's and the client's lists show them
    ...Object.entries(STATUS).map(([s, term]) => [`audits.evidenceRequests.status.${s}`, term] as const),
    ...(['OPEN', 'SUBMITTED', 'RETURNED', 'ACCEPTED'] as const).map((s) => [`clientRequests.status.${s}`, STATUS[s]] as const),
    // The history
    ...Object.entries(STEP).map(([s, term]) => [`requestPage.step.${s}`, term] as const),
];

/** The place's text must SAY the term. */
const SAYS: ReadonlyArray<readonly [string, Term]> = [
    ...Object.entries(STEP).map(([s, term]) => [`requestPage.stepBy.${s}`, term] as const),
    // What "open or returned" and "submitted" counts are described as
    ...['clientDashboard.waitingHint', 'clientDashboard.upcomingHint', 'auditDashboard.kpi.overdueHint', 'auditDashboard.kpi.upcomingHint', 'firmDashboard.kpi.overdueHint', 'firmDashboard.kpi.upcomingHint'].flatMap(
        (path) => [[path, MANY.OPEN] as const, [path, MANY.RETURNED] as const],
    ),
    ...['clientDashboard.withAuditorHint', 'auditDashboard.kpi.awaitingReviewHint', 'firmDashboard.kpi.awaitingReviewHint'].map(
        (path) => [path, MANY.SUBMITTED] as const,
    ),
    ['clientRequests.submitted', STATUS.SUBMITTED],
    ['clientRequests.submittedAt', STATUS.SUBMITTED],
    ['clientDashboard.returnedTitle', MANY.RETURNED],
    ['audits.evidenceRequests.findReplace.skip.WRONG_STATUS', STATUS.SUBMITTED],
    ['audits.evidenceRequests.email.opened', { en: 'sent', bg: 'изпратена' }],
    ['audits.evidenceRequests.import.createdOpen', { en: 'sent', bg: 'изпратена' }],
    // The bells. English stores "was opened for you", which stored rows are matched on.
    ['notificationBodies.stock.EVIDENCE_REQUEST_OPENED', { en: 'opened', bg: STATUS.OPEN.bg }],
    ['notificationBodies.stock.EVIDENCE_REQUEST_SUBMITTED', STATUS.SUBMITTED],
    ['notificationBodies.stock.EVIDENCE_REQUEST_RETURNED', STATUS.RETURNED],
    ['notificationBodies.stock.EVIDENCE_REQUEST_REOPENED', STATUS.RETURNED],
    ['notificationBodies.stock.EVIDENCE_REQUEST_ACCEPTED', STATUS.ACCEPTED],
    ['notificationBodies.stock.EVIDENCE_REQUEST_CANCELLED', STATUS.CANCELLED],
    ['notificationTitles.stock.EVIDENCE_REQUEST_RETURNED', STATUS.RETURNED],
    ['notificationTitles.stock.EVIDENCE_REQUEST_CANCELLED', STATUS.CANCELLED],
    ['notificationTitles.stock.EVIDENCE_REQUEST_SUBMITTED', MANY.SUBMITTED],
];

const inLanguages = <T,>(rows: ReadonlyArray<readonly [string, T]>) =>
    LOCALES.flatMap((lang) => rows.map(([path, term]) => [lang, path, term] as const));

describe('an evidence request is worded one way on every screen', () => {
    it.each(inLanguages(IS))('%s %s is the shared word', (lang, path, term) => {
        expect(msg(lang, path).toLowerCase()).toBe(term[lang].toLowerCase());
    });

    it.each(inLanguages(SAYS))('%s %s uses the shared word', (lang, path, term) => {
        expect({ path, text: msg(lang, path), ok: says(msg(lang, path), term[lang]) }).toEqual({
            path,
            text: msg(lang, path),
            ok: true,
        });
    });

    it('never gives two statuses, or the two sides, one word', () => {
        for (const lang of LOCALES) {
            expect(new Set(Object.values(STATUS).map((t) => t[lang])).size).toBe(Object.keys(STATUS).length);
            expect(new Set(Object.values(STEP).map((t) => t[lang])).size).toBe(Object.keys(STEP).length);
        }
        expect(ASKED_BY.bg).not.toBe(ASKED_OF.bg);
    });

    it('names each side of a new request as its page will', () => {
        // English labels the fields for the person filling them in ("Requesters", "Ask").
        expect(msg('bg', 'audits.evidenceRequests.form.labelRequesters')).toBe(ASKED_BY.bg);
        expect(msg('bg', 'audits.evidenceRequests.form.labelRequestees')).toBe(ASKED_OF.bg);
    });

    it('gives the two steps two different verbs: the auditor sends, the client submits', () => {
        expect(msg('bg', 'audits.evidenceRequests.transition.OPEN')).toBe('Изпрати');
        expect(msg('bg', 'audits.evidenceRequests.form.request')).toBe('Изпрати');
        expect(msg('bg', 'audits.evidenceRequests.transition.SUBMIT')).toBe('Подай');
        expect(says(msg('bg', 'clientRequests.submit'), 'Подаване')).toBe(true);
        expect(says(msg('bg', 'auditCodes.action.EVIDENCE_REQUEST_OPENED'), 'Изпращане')).toBe(true);
        expect(says(msg('bg', 'auditCodes.action.EVIDENCE_REQUEST_SUBMITTED'), 'Подаване')).toBe(true);
    });
});

describe('the spreadsheet uses the screens’ words', () => {
    it.each(LOCALES)('in %s', (lang) => {
        const w = requestExportWording(lang);
        expect(w.status).toEqual(Object.fromEntries(Object.entries(STATUS).map(([s, t]) => [s, t[lang]])));
        expect(w.sheets.requests.toLowerCase()).toBe(REQUESTS[lang]);
        expect(w.columns).toMatchObject({
            overdue: OVERDUE[lang],
            requesters: ASKED_BY[lang],
            requestees: ASKED_OF[lang],
            openedAt: STEP.OPENED[lang],
            submittedAt: STEP.SUBMITTED[lang],
        });
        expect(w.columns.requestNumber.toLowerCase()).toBe(REQUEST[lang]);
        expect(says(w.columns.askedOfMe, ASKED_OF[lang])).toBe(true);
        expect(leaves(w).filter(([, text]) => OLD_WORD.test(text))).toEqual([]);
    });
});

describe('the emails use the screens’ words', () => {
    const request = { number: 4, title: 'T', dueDate: '2026-12-21T00:00:00.000Z' };
    const base = { recipientName: 'N', auditTitle: 'A', tenantSlug: 's', requestId: 'r' };
    const waiting = (status: 'OPEN' | 'RETURNED', overdue: boolean) => ({ ...request, auditTitle: 'A', status, overdue });

    it.each(LOCALES)('in %s', async (lang) => {
        const w = await emailWording(lang);
        const opened = [true, false].map((toClient) =>
            buildEvidenceRequestsOpenedEmail(
                { recipientName: 'N', requesterName: 'B', auditTitle: 'A', auditId: 'a', tenantSlug: 's', requests: [request], toClient },
                w,
            ),
        );
        const returned = buildEvidenceRequestReturnedEmail({ ...base, request }, w);
        const due = (['week', 'day', 'today'] as const).map((window) => buildEvidenceRequestDueEmail({ ...base, window, request }, w));
        const digest = buildClientRequestDigestEmail(
            { recipientName: 'N', tenantSlug: 's', requests: [waiting('OPEN', true), waiting('RETURNED', false)] },
            w,
        );

        for (const mail of [...opened, returned, ...due, digest]) {
            expect({ subject: mail.subject, named: NOUN[lang].test(`${mail.subject}\n${mail.bodyText}`) }).toEqual({ subject: mail.subject, named: true });
            expect(Object.values(mail).filter((text) => typeof text === 'string' && OLD_WORD.test(text))).toEqual([]);
        }
        expect(says(returned.subject, STATUS.RETURNED[lang])).toBe(true);
        expect(says(digest.bodyText, OVERDUE[lang])).toBe(true);
        expect(says(digest.bodyText, STATUS.RETURNED[lang])).toBe(true);
    });
});

/** The catalogue's evidence-request texts, by where they live. */
const NAMESPACES =
    /^(audits\.evidenceRequests|clientArea|clientRequests|clientDashboard|request(Groups|Items|Page|People|Tags|Templates)|evidenceRequestExport|myDay|auditDashboard|firmDashboard|notifications\.requestStatusBells|org\.settings\.requestFields)\./;
const KEYS = /evidence[-_]?request|requestFieldsChanged|request_status_bells|firm_request_field/i;
/** Texts about them that neither rule nor their English finds. */
const ALSO = ['login.subtitleAudit', 'admin.clientPeople.description'];

describe('a Bulgarian reader meets one noun for it, „заявка“', () => {
    const english = new Map(leaves(enMessages));
    const bulgarian = leaves(bgMessages);
    const requestTexts = bulgarian.filter(
        ([path]) => NAMESPACES.test(path) || KEYS.test(path) || ALSO.includes(path) || /\bevidence requests?\b/i.test(english.get(path) ?? ''),
    );

    it('reads a real population', () => {
        expect(requestTexts.length).toBeGreaterThan(600);
        expect(requestTexts.map(([path]) => path)).toEqual(
            expect.arrayContaining([...ALSO, 'clientArea.requests', 'calendar.source.evidence-request', 'auditCodes.entity.audit_firm_request_field']),
        );
    });

    it('in every message about one', () => {
        expect(requestTexts.filter(([, text]) => OLD_WORD.test(text))).toEqual([]);
    });

    it('wherever English says "evidence request"', () => {
        const other = requestTexts.filter(
            ([path, text]) => /\bevidence requests?\b/i.test(english.get(path) ?? '') && !NOUN.bg.test(text),
        );
        expect(other).toEqual([]);
    });

    it('in every sentence the server refuses with', () => {
        const files = repoRelativeFiles().filter((f) =>
            f.startsWith('src/') && /(evidence-request|client-request|client-scope|firm-request-fields|client-people|client-weekly)[^/]*\.ts$|\/(evidence-requests|client\/requests)\//.test(f),
        );
        const dictionary = errorsBg as Record<string, string>;
        const raised = collectErrorSources(files).map((s) => s.source);
        const about = [...new Set([...raised, ...Object.keys(dictionary).filter((s) => /evidence request/i.test(s))])];
        expect(about.length).toBeGreaterThan(90);
        expect(about.filter((s) => OLD_WORD.test(dictionary[s] ?? ''))).toEqual([]);
        expect(
            Object.entries(dictionary).filter(([s, text]) => /evidence request/i.test(s) && !NOUN.bg.test(text)),
        ).toEqual([]);
    });
});
