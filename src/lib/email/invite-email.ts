/**
 * Invite email — sends the acceptance link to an invited recipient.
 *
 * Invites previously only minted a token + URL that an admin had to
 * copy and share out-of-band; the "Invite by email" button never
 * actually emailed anyone. This wires the invite-create flow to the
 * shared mailer so the recipient gets the link directly.
 *
 * Delivery is best-effort and fail-open: the invite row is already
 * committed before this runs, so a mailer outage (or the dev/console
 * sink when no SMTP is configured) never fails invite creation — the
 * caller still returns the URL so the admin can copy it as a fallback.
 * The boolean result lets the caller tell the admin whether the email
 * actually went out — and the console sink counts as NOT sent.
 *
 * Mirrors the send shape of `src/lib/auth/email-verification.ts`.
 */
import type { ProductEdition } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { sendEmail } from '@/lib/mailer';
import { supportLine } from '@/lib/support/support-line';
import { auditEditionSenderAddress } from '@/lib/email/sender-identity';
import { rebaseAppLinks } from '@/lib/edition/workspace-email-links';
import { logger } from '@/lib/observability/logger';
import { DEFAULT_LOCALE, type Locale } from '@/lib/locale-constants';
import { readWorkspaceLocale } from '@/lib/i18n/workspace-text';
import { prisma } from '@/lib/prisma';
import { emailWording, htmlMessage } from '@/app-layer/notifications/email-wording';

export interface InviteEmailParams {
    /** Recipient address (the invited email). */
    to: string;
    /** Absolute acceptance URL (origin already prepended by the caller). */
    acceptUrl: string;
    /** "organization" or "workspace" — the kind of space being joined. */
    kind: 'organization' | 'workspace';
    /** Human-facing name of the org / tenant (slug or display name). */
    spaceName: string;
    /** Human-facing role label, e.g. "Org admin", "Editor", in `locale`. */
    roleLabel: string;
    /**
     * The workspace being joined. Its default language is the email's
     * (#5996, owner decision 2026-11-28), as for every email. An organization
     * has no language of its own, so an organization invite passes none and
     * stays English.
     */
    tenantId?: string;
    /**
     * The role's code (`EDITOR`), worded in the email's language; a code the
     * catalogue does not word falls back to `roleLabel`.
     */
    role?: string;
    /**
     * The language to write in, when the caller chose one: a Client's
     * invitation is written in the inviter's language (Infleqt Audit 2c,
     * owner decision 50), not the workspace's default.
     */
    locale?: Locale;
    /** The space's product edition, when the caller already holds it (an organization invite). */
    edition?: ProductEdition;
    /** Display name of the inviting admin, if known. */
    invitedByName?: string | null;
    /** Invite expiry, for the "expires in N days" line. */
    expiresAt: Date;
    /** Stamped at the send site (Date.now() is unavailable in some sandboxes). */
    now?: Date;
}

/**
 * The workspace's default language, or English when there is no workspace
 * (an organization invite) or it cannot be read: the invite is already
 * committed, and a language is no reason to send nothing.
 */
async function inviteLocale(tenantId: string | undefined): Promise<Locale> {
    if (!tenantId) return DEFAULT_LOCALE;
    try {
        return await readWorkspaceLocale(prisma, tenantId);
    } catch (err) {
        logger.warn('invite.email_locale_unreadable', {
            component: 'invite-email',
            error: err instanceof Error ? err.message : String(err),
        });
        return DEFAULT_LOCALE;
    }
}

/**
 * The roles an invite can grant, worded by the catalogue
 * (`workspaceText.emails.invite.role`). An invite never grants any other.
 */
const WORDED_ROLES: ReadonlySet<string> = new Set([
    'OWNER',
    'ADMIN',
    'EDITOR',
    'READER',
    'AUDITOR',
    'EXTERNAL_AUDITOR',
    'CLIENT',
]);

/** The roles an audit firm's invite names in the firm's words (`invite.roleAudit`). */
const AUDIT_WORDED_ROLES: ReadonlySet<string> = new Set(['OWNER', 'ADMIN', 'AUDITOR', 'ORG_OWNER', 'ORG_ADMIN', 'ORG_READER']);

/** The workspace's edition, or the whole product when it cannot be read: wording only. */
async function inviteEdition(tenantId: string): Promise<ProductEdition> {
    try {
        return await readTenantEdition({ tenantId });
    } catch (err) {
        logger.warn('invite.email_edition_unreadable', {
            component: 'invite-email',
            error: err instanceof Error ? err.message : String(err),
        });
        return 'COMPLIANCE';
    }
}

function daysUntil(expiresAt: Date, now: Date): number {
    return Math.max(
        1,
        Math.ceil((expiresAt.getTime() - now.getTime()) / 86_400_000),
    );
}

/**
 * Send the invite acceptance email. Returns `{ sent }` — `false` on any
 * mailer failure (already logged) AND when no transport is configured
 * (the console sink logs the message and delivers it to nobody); never
 * throws.
 */
export async function sendInviteEmail(
    params: InviteEmailParams,
): Promise<{ sent: boolean }> {
    const {
        to,
        kind,
        spaceName,
        roleLabel,
        invitedByName,
        expiresAt,
        now = new Date(),
        tenantId,
        role,
    } = params;

    const locale = params.locale ?? (await inviteLocale(tenantId));
    const { t } = await emailWording(locale);
    // An audit firm names its roles Partner, Manager and Auditor (Infleqt
    // Audit 1c). A workspace invite's edition is its workspace's; an
    // organization invite says its own.
    const audit = (params.edition ?? (tenantId ? await inviteEdition(tenantId) : 'COMPLIANCE')) === 'AUDIT';
    // An audit firm's invitation links to the audit domain and leaves from
    // its sender (Infleqt Audit 5a, owner decisions 182 and 183).
    const acceptUrl = rebaseAppLinks(params.acceptUrl, audit ? 'AUDIT' : 'COMPLIANCE');
    const roleText =
        role && audit && AUDIT_WORDED_ROLES.has(role)
            ? t(`invite.roleAudit.${role}`)
            : role && WORDED_ROLES.has(role)
              ? t(`invite.role.${role}`)
              : roleLabel;
    const inviter = invitedByName?.trim();
    const days = daysUntil(expiresAt, now);
    const subject = t('invite.subject', { space: spaceName });
    const sentenceKey = inviter ? `invite.invitedBy.${kind}` : `invite.invited.${kind}`;
    const quoted = t('common.quoted', { text: spaceName });
    const support = supportLine((address) => t('common.support', { address }));

    const text = [
        t(sentenceKey, { inviter: inviter ?? '', space: quoted, role: roleText }),
        '',
        t('invite.accept'),
        acceptUrl,
        '',
        t('invite.expires', { days }),
        t('invite.ignore'),
        ...support.text,
    ].join('\n');

    // Every value is escaped: the workspace's name and the inviter's are
    // chosen by people, and this mail leaves from the deployment's own sender.
    const html = [
        `<p>${htmlMessage(t, sentenceKey, {
            inviter: escapeHtml(inviter ?? ''),
            space: `<strong>${escapeHtml(spaceName)}</strong>`,
            role: `<strong>${escapeHtml(roleText)}</strong>`,
        }, escapeHtml)}</p>`,
        `<p><a href="${escapeHtml(acceptUrl)}">${escapeHtml(t('invite.acceptLink'))}</a></p>`,
        `<p style="color:#667085;font-size:13px">${escapeHtml(`${t('invite.expires', { days })} ${t('invite.ignore')}`)}</p>`,
        support.html,
    ].join('');

    try {
        // `delivered` is false on the console sink (no SMTP configured):
        // the message was only logged, so the invitee received nothing and
        // the admin must not be told otherwise.
        const { delivered } = await sendEmail({
            to,
            subject,
            text,
            html,
            ...(audit ? { from: auditEditionSenderAddress() } : {}),
        });
        return { sent: delivered };
    } catch (err) {
        logger.warn('invite.email_send_failed', {
            component: 'invite-email',
            kind,
            error: err instanceof Error ? err.message : String(err),
        });
        return { sent: false };
    }
}

function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}
