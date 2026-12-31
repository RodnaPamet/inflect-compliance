/**
 * The three emails about a guest's place in a project (Islestone module 8.4g): that they
 * are invited, that another project was opened to them, and that what they may do in one
 * has changed. Sent at once by the request that did it, and best effort like every
 * invitation (`invite-email.ts`): what happened stands whether or not the email goes out,
 * and the answer says which.
 *
 * It says who let them in, the project, the workspace and what they may do there, and
 * nothing of the project itself. They are not notices somebody may unsubscribe from: each
 * tells the person what a stranger has opened to them. An audit firm's workspace has no
 * guests, so there is one sender and one origin.
 */
import { emailWording, htmlMessage } from '@/app-layer/notifications/email-wording';
import { DEFAULT_LOCALE, resolveLocale, type Locale } from '@/lib/locale-constants';
import { sendEmail } from '@/lib/mailer';
import { supportLine } from '@/lib/support/support-line';
import type { PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { logger } from '@/lib/observability/logger';
import { prisma } from '@/lib/prisma';

export interface ProjectGuestEmail {
    kind: 'INVITED' | 'ADDED' | 'LEVEL';
    to: string;
    tenantId: string;
    projectName: string;
    level: PmGuestLevel;
    /** The invitation's link, or the project's page; absolute. */
    url: string;
    /** Who did it, by name; without one the sentence says nobody. */
    by: string | null;
    /** The day an invitation ends. */
    expiresAt?: Date;
    /** The language to write in; without one, the workspace's. An invitation goes out in the inviter's, as a Client's does. */
    locale?: Locale;
}

/** The workspace's name and its language. One that cannot be read is no reason to send nothing. */
async function workspaceOf(tenantId: string): Promise<{ name: string; locale: Locale }> {
    try {
        const row = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, defaultLocale: true } });
        return { name: row?.name ?? '', locale: resolveLocale(row?.defaultLocale) };
    } catch (err) {
        logger.warn('project_guest.email_workspace_unreadable', { component: 'project-guest-email', error: err instanceof Error ? err.message : String(err) });
        return { name: '', locale: DEFAULT_LOCALE };
    }
}

const DAY_MS = 86_400_000;

export async function sendProjectGuestEmail(mail: ProjectGuestEmail, now: Date = new Date()): Promise<{ sent: boolean }> {
    const workspace = await workspaceOf(mail.tenantId);
    const { t } = await emailWording(mail.locale ?? workspace.locale);
    const by = mail.by?.trim() ?? '';
    const line = `projectGuest.line.${by ? 'by' : 'nobody'}.${mail.kind}`;
    const may = t(`projectGuest.may.${mail.level}`);
    const invited = mail.kind === 'INVITED';
    const press = t(invited ? 'invite.acceptLink' : 'projectGuest.open');
    const small = invited
        ? [t('projectGuest.forThisAddress'), ...(mail.expiresAt ? [t('invite.expires', { days: Math.max(1, Math.ceil((mail.expiresAt.getTime() - now.getTime()) / DAY_MS)) })] : []), t('invite.ignore')]
        : [t('projectGuest.why')];
    const support = supportLine((address) => t('common.support', { address }));

    const text = [t(line, { by, project: t('common.quoted', { text: mail.projectName }), space: workspace.name }), may, '', `${press}:`, mail.url, '', ...small, ...support.text].join('\n');
    // Every value is escaped: people chose all of them, and this leaves from the deployment's own sender.
    const html = [
        `<p>${htmlMessage(t, line, { by: escapeHtml(by), project: `<strong>${escapeHtml(mail.projectName)}</strong>`, space: `<strong>${escapeHtml(workspace.name)}</strong>` }, escapeHtml)} ${escapeHtml(may)}</p>`,
        `<p><a href="${escapeHtml(mail.url)}">${escapeHtml(press)}</a></p>`,
        `<p style="color:#667085;font-size:13px">${escapeHtml(small.join(' '))}</p>`,
        support.html,
    ].join('');
    try {
        const { delivered } = await sendEmail({ to: mail.to, subject: t(`projectGuest.subject.${mail.kind}`, { project: mail.projectName }), text, html });
        // False on the console sink: it was logged, and nobody received it.
        return { sent: delivered };
    } catch (err) {
        logger.warn('project_guest.email_send_failed', { component: 'project-guest-email', kind: mail.kind, error: err instanceof Error ? err.message : String(err) });
        return { sent: false };
    }
}

const escapeHtml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
