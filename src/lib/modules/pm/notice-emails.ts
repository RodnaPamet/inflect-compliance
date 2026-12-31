/**
 * The PM module's emails to its members (Islestone module A12e; Islestone's
 * `email/{work-item-assigned,work-item-waiting-on,work-item-mentioned,work-item-review,notification-digest}.tsx`,
 * same licensor), in the workspace's language: an item is yours (or several,
 * assigned in one action), an item waits on you, you were mentioned, your
 * review is asked or an item was returned, your timesheet was returned (A20a),
 * you were mentioned on a page (A26a), somebody commented on an item you watch
 * (A38a), a checklist section is ready for your sign-off (A33d), a checklist record
 * was completed (A33e; `./record-email.ts`), an automation
 * rule told you something (A35c), an agent was handed your item, asks something
 * about it or stopped working on it (6.3b), a status report's draft waits for you
 * or a report was filed (7.4c), and the daily digest.
 *
 * They name an item's key, title and type, a page's title, a checklist record and
 * its section, a status report, its period and which of its sections a model drafted, a due date, a review step, who did it, a bell's own sentence, and the words an automation rule was
 * given to say: never a description's, a page's, a comment's, a review
 * response's or a returned timesheet's text, which are encrypted at rest while
 * an email is not (Islestone's decision 130), but for the comment an email about a
 * comment carries while the deployment opens comment by email (A38a; its
 * decision 714): the outbox drops that body once it is sent (756). Each
 * links into the app with an absolute link its sender built.
 */
import type { EmailNotificationType } from '@prisma/client';

import { workspaceTranslator, type WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import type { ModuleEmailContent, ModuleEmailFields, ModuleEmailLine } from '@/lib/modules/email-templates';
import { STATUS_REPORT_SECTIONS } from '@/lib/pm/status/report-types';
import { sanitizeRichTextHtml } from '@/lib/security/sanitize';

import { button, escapeHtml, field, htmlEmail, lines, oneLine, paragraph, text } from './email-html';
import { PM_NOTIFICATION_SENTENCES, readWho } from './notification-sentences';

/** When a due item falls, from the reader's today. In the digest's order. */
export const DUE_GROUPS = ['OVERDUE', 'TODAY', 'SOON'] as const;
export type DueGroup = (typeof DUE_GROUPS)[number];

const LINK = 'color: #4f46e5; text-decoration: none;';
const link = (href: string | null, label: string) => (href ? `<a href="${escapeHtml(href)}" style="${LINK}">${escapeHtml(label)}</a>` : escapeHtml(label));
const line = (html: string) => `<p style="color: #444; line-height: 1.5; margin: 2px 0;">${html}</p>`;
const subheading = (s: string) => `<h3 style="color: #1a1a2e; font-size: 15px; margin: 20px 0 4px;">${escapeHtml(s)}</h3>`;
const callout = (labels: readonly string[]) =>
    `<div style="background: #f4f6fa; border-left: 4px solid #4f46e5; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">${labels.map((l) => `<p style="margin: 0; font-weight: 600; color: #444;">${escapeHtml(l)}</p>`).join('')}</div>`;

/** The email of one act: who did what, the item or items it names, a comment's words or a sentence more where it carries them, and one button. */
function act(subject: string, heading: string, greeting: string, lede: string, labels: readonly string[], href: string, action: string, comment?: Quoted): ModuleEmailContent {
    return {
        subject: oneLine(subject),
        bodyText: [greeting, '', lede, '', ...labels.map((l) => `  ${l}`), '', ...(comment ? [comment.text, ''] : []), `${action}: ${href}`, ...(comment?.reply ? ['', comment.reply] : [])].join('\n'),
        bodyHtml: htmlEmail(heading, [paragraph(greeting), paragraph(lede), callout(labels), ...(comment ? [comment.html] : []), button(href, action), ...(comment?.reply ? [paragraph(comment.reply)] : [])]),
    };
}

/** A comment's words as an email carries them, and how to answer it by email for whoever may (A38a); neither while the payload brings none. */
interface Quoted {
    text: string;
    html: string;
    reply: string | null;
}

function quoted(fields: ModuleEmailFields, t: WorkspaceTranslator): Quoted | undefined {
    const [words, html] = [text(fields, 'commentText'), text(fields, 'commentHtml')];
    if (!words || !html) return undefined;
    return {
        text: words,
        html: `<div style="border: 1px solid #d9dee8; padding: 4px 16px; margin: 16px 0; border-radius: 4px; color: #1a1a2e;">${sanitizeRichTextHtml(html)}</div>`,
        reply: text(fields, 'replyable') ? t('commented.reply') : null,
    };
}

/** That a model drafted some of a filed status report's texts, and which (7.4d); nothing where people wrote them all. */
async function draftedByModel(fields: ModuleEmailFields, t: WorkspaceTranslator, locale: Locale): Promise<Quoted | undefined> {
    const keys = text(fields, 'draftedByModel')?.split(' ') ?? [];
    const known = STATUS_REPORT_SECTIONS.filter((key) => keys.includes(key));
    if (known.length === 0) return undefined;
    const title = await workspaceTranslator(locale, 'modules.pm.statusReports.sections');
    const says = t('reportDraftedByModel', { sections: known.map((key) => title(key)).join(', ') });
    return { text: says, html: paragraph(says), reply: null };
}

/** The acts these emails tell a member of. */
const ACTS: readonly EmailNotificationType[] = ['PM_WORK_ITEM_ASSIGNED', 'PM_WORK_ITEM_WAITING_ON', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_REVIEW_REQUESTED', 'PM_WORK_ITEM_REVIEW_RETURNED', 'PM_TIMESHEET_RETURNED', 'PM_PAGE_MENTIONED', 'PM_AUTOMATION_NOTICE', 'PM_WORK_ITEM_COMMENTED', 'PM_CHECKLIST_SIGN_OFF_REQUESTED', 'PM_CHECKLIST_RECORD_COMPLETED', 'PM_DELEGATE_STARTED', 'PM_DELEGATE_QUESTION', 'PM_DELEGATE_ENDED', 'PM_STATUS_REPORT_DRAFTED', 'PM_STATUS_REPORT_FILED'];

/** The email to a member for `type`, or null when the type is not one of these. */
export async function buildNoticeEmail(type: EmailNotificationType, fields: ModuleEmailFields, locale: Locale): Promise<ModuleEmailContent | null> {
    if (type !== 'PM_NOTIFICATION_DIGEST' && !ACTS.includes(type)) return null;
    const t = await workspaceTranslator(locale, 'modules.pm.emails.notice');
    const greeting = t('greeting', { name: field(fields, 'name') });
    if (type === 'PM_NOTIFICATION_DIGEST') return digest(fields, greeting, t, locale);
    const by = text(fields, 'who');
    const who = by && readWho(by, t('mentioned.anAgent'));
    const href = field(fields, 'link');
    if (type === 'PM_TIMESHEET_RETURNED') {
        const kind = text(fields, 'reopened') ? 'timesheet.reopened' : 'timesheet.returned';
        const week = t('timesheet.week', { date: dateText(locale, field(fields, 'week')) });
        const said = act(t(`${kind}.subject`), t(`${kind}.heading`), greeting, t(`${kind}.line`, { who: who ?? t('mentioned.somebody') }), [week], href, t('timesheet.open'));
        return { ...said, subject: oneLine(`${said.subject}: ${week}`) };
    }
    if (type === 'PM_AUTOMATION_NOTICE') {
        const rule = field(fields, 'rule');
        const open = { item: 'openItem', page: 'pageMentioned.open' }[text(fields, 'opens') ?? ''] ?? 'openMyWork';
        return act(t('automation.subject', { rule }), t('automation.heading'), greeting, t('automation.line', { rule }), [field(fields, 'words')], href, t(open));
    }
    if (type === 'PM_WORK_ITEM_ASSIGNED') {
        const items = lines(fields, 'items').flatMap((i) => i.label ?? []);
        if (items.length > 1) {
            const count = items.length;
            return act(t('assignedList.subject', { count }), t('assignedList.heading'), greeting, who ? t('assignedList.line', { who, count }) : t('assignedList.lineNobody', { count }), items, href, t('openMyWork'));
        }
    }
    const label = field(fields, 'label');
    switch (type) {
        case 'PM_WORK_ITEM_ASSIGNED':
            return act(t('assigned.subject', { label }), t('assigned.heading'), greeting, who ? t('assigned.line', { who }) : t('assigned.lineNobody'), [label], href, t('openItem'));
        case 'PM_WORK_ITEM_WAITING_ON':
            return act(t('waitingOn.subject', { label }), t('waitingOn.heading'), greeting, who ? t('waitingOn.line', { who }) : t('waitingOn.lineNobody'), [label], href, t('openItem'));
        case 'PM_WORK_ITEM_MENTIONED': {
            const where = field(fields, 'where') === 'comment' ? 'mentioned.comment' : 'mentioned.description';
            return act(t('mentioned.subject', { label }), t('mentioned.heading'), greeting, t(where, { who: who ?? t('mentioned.somebody') }), [label], href, t('openItem'), quoted(fields, t));
        }
        case 'PM_WORK_ITEM_COMMENTED':
            return act(t('commented.subject', { label }), t('commented.heading'), greeting, t('commented.line', { who: who ?? t('mentioned.somebody') }), [label], href, t('openItem'), quoted(fields, t));
        case 'PM_PAGE_MENTIONED':
            return act(t('pageMentioned.subject', { label }), t('mentioned.heading'), greeting, t('pageMentioned.line', { who: who ?? t('mentioned.somebody') }), [label], href, t('pageMentioned.open'));
        case 'PM_CHECKLIST_SIGN_OFF_REQUESTED':
            return act(t('signOff.subject', { label }), t('signOff.heading'), greeting, t('signOff.line', { record: field(fields, 'record') }), [label], href, t('signOff.open'));
        case 'PM_CHECKLIST_RECORD_COMPLETED': {
            const counts = Object.fromEntries(['passed', 'failed', 'notApplicable', 'opened'].map((k) => [k, field(fields, k)]));
            const pdf = t('recordCompleted.pdf.unavailable');
            return act(t('recordCompleted.subject', { label }), t('recordCompleted.heading'), greeting, t('recordCompleted.line', counts), [label], href, t('signOff.open'), { text: pdf, html: paragraph(pdf), reply: null });
        }
        case 'PM_DELEGATE_STARTED':
        case 'PM_DELEGATE_QUESTION':
        case 'PM_DELEGATE_ENDED':
        case 'PM_STATUS_REPORT_DRAFTED':
        case 'PM_STATUS_REPORT_FILED': {
            // The bell's own words, so the two never say different things.
            const said = (await bellWords(locale))({ type, title: field(fields, 'title'), message: field(fields, 'message') });
            const drafted = await draftedByModel(fields, t, locale);
            const open = type === 'PM_STATUS_REPORT_DRAFTED' || type === 'PM_STATUS_REPORT_FILED' ? 'openStatusReport' : 'openItem';
            return act(`${said.title}: ${label}`, said.title, greeting, said.message, [label], href, t(open), drafted);
        }
        case 'PM_WORK_ITEM_REVIEW_REQUESTED':
        case 'PM_WORK_ITEM_REVIEW_RETURNED': {
            const copy = type === 'PM_WORK_ITEM_REVIEW_REQUESTED' ? 'reviewRequested' : 'reviewReturned';
            const step = field(fields, 'step');
            return act(t(`${copy}.subject`, { label }), t(`${copy}.heading`), greeting, who ? t(`${copy}.line`, { who, step }) : t(`${copy}.lineNobody`, { step }), [label], href, t('openItem'));
        }
        default:
            return null;
    }
}

const GROUP_KEYS: Readonly<Record<DueGroup, string>> = { OVERDUE: 'digest.overdue', TODAY: 'digest.today', SOON: 'digest.soon' };

/** A date-only due date in words; never shifted by a zone. */
const dateText = (locale: Locale, ymd: string) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${ymd}T00:00:00Z`));

/** A stored bell in the workspace's language; one nobody can read back stays as stored. */
async function bellWords(locale: Locale): Promise<(stored: { type: string; title: string; message: string }) => { title: string; message: string }> {
    const [titles, bodies] = [await workspaceTranslator(locale, 'notificationTitles'), await workspaceTranslator(locale, 'notificationBodies')];
    return (stored) => PM_NOTIFICATION_SENTENCES.localize(stored, titles, bodies, (ymd) => dateText(locale, ymd)) ?? stored;
}

/** The daily digest: the items due, then the day's unread bells, each in the workspace's language. */
async function digest(fields: ModuleEmailFields, greeting: string, t: WorkspaceTranslator, locale: Locale): Promise<ModuleEmailContent> {
    const due = lines(fields, 'due');
    const moreDue = Number(text(fields, 'moreDue') ?? 0);
    const bells = lines(fields, 'bells');
    const moreBells = Number(text(fields, 'moreBells') ?? 0);
    const words = await bellWords(locale);
    const dueText = (l: ModuleEmailLine) => {
        const params = { key: l.key ?? '', title: l.title ?? '', date: dateText(locale, l.dueDate ?? '') };
        return l.waitingOnYou ? t('digest.dueLineWaiting', params) : t('digest.dueLine', params);
    };
    const bellText = (l: ModuleEmailLine) => words({ type: l.type ?? '', title: l.title ?? '', message: l.message ?? '' });
    const dueTotal = due.length + moreDue;
    const bellTotal = bells.length + moreBells;
    const parts = [...(dueTotal > 0 ? [t('digest.subjectDue', { count: dueTotal })] : []), ...(bellTotal > 0 ? [t('digest.subjectBells', { count: bellTotal })] : [])].join(', ');

    const plain: string[] = [greeting, ''];
    const html: string[] = [paragraph(greeting)];
    if (dueTotal > 0) {
        plain.push(t('digest.dueHeading'));
        html.push(subheading(t('digest.dueHeading')));
        for (const group of DUE_GROUPS) {
            const rows = due.filter((l) => l.group === group);
            if (rows.length === 0) continue;
            const heading = `${t(GROUP_KEYS[group])} (${rows.length})`;
            plain.push('', heading, ...rows.map((l) => `  ${dueText(l)}${l.link ? ` ${l.link}` : ''}`));
            html.push(line(`<strong>${escapeHtml(heading)}</strong>`), ...rows.map((l) => line(link(l.link, dueText(l)))));
        }
        if (moreDue > 0) {
            plain.push(t('digest.moreDue', { count: moreDue }));
            html.push(line(escapeHtml(t('digest.moreDue', { count: moreDue }))));
        }
        plain.push('');
    }
    if (bellTotal > 0) {
        plain.push(t('digest.bellsHeading'));
        html.push(subheading(t('digest.bellsHeading')));
        for (const l of bells) {
            const said = bellText(l);
            plain.push(`  ${said.title}: ${said.message}${l.link ? ` ${l.link}` : ''}`);
            html.push(line(`<strong>${escapeHtml(said.title)}</strong>: ${link(l.link, said.message)}`));
        }
        if (moreBells > 0) {
            plain.push(t('digest.moreBells', { count: moreBells }));
            html.push(line(escapeHtml(t('digest.moreBells', { count: moreBells }))));
        }
        plain.push('');
    }
    const home = field(fields, 'homeLink');
    const preferences = field(fields, 'preferencesLink');
    plain.push(`${t('openMyWork')}: ${home}`, '', t('digest.why'), `${t('digest.change')}: ${preferences}`);
    html.push(`<div style="margin: 20px 0;">${button(home, t('openMyWork'))}</div>`, paragraph(t('digest.why'), ' font-size: 12px;'), line(link(preferences, t('digest.change'))));
    return { subject: oneLine(t('digest.subject', { parts })), bodyText: plain.join('\n'), bodyHtml: htmlEmail(t('digest.heading'), html) };
}
