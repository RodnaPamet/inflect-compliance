/**
 * The one place an email type of a module becomes a message (Islestone
 * module A9; the email twin of the job runner's and the event contracts'
 * seams). Platform's email builder (`enqueueEmail`) asks this module first
 * for any type, and gets `null` for every type that is not a module's, so a
 * Platform or GRC file never names a module's type and a module's templates
 * live in its own tree (`src/lib/modules/<m>/emails`, the SEAM in
 * `eslint-rules/module-boundaries.js`). The dependency points from the
 * platform to the module, never back.
 *
 * A module's type carries its module's prefix (decision 845: `PM_`), and its
 * payload names the module (`ModuleEmailPayload`), so neither can reach
 * another module's templates.
 */
import type { EmailNotificationType } from '@prisma/client';

import type { Locale } from '@/lib/locale-constants';
import type { EmailAttachment } from '@/lib/mailer';
import type { GrantedModuleId } from '@/lib/modules/gate';

/** The fields a module's template reads: plain values, or a list of lines of plain values (a digest's items). */
export type ModuleEmailLine = Readonly<Record<string, string | null>>;
export type ModuleEmailFields = Readonly<Record<string, string | null | readonly ModuleEmailLine[]>>;

/** A module email's payload: its module and the fields its template reads. */
export interface ModuleEmailPayload {
    readonly module: GrantedModuleId;
    readonly fields: ModuleEmailFields;
}

export interface ModuleEmailContent {
    subject: string;
    bodyText: string;
    bodyHtml: string;
}

/** The module an email type belongs to, by its prefix; `null` for Platform's and GRC's own. */
export function moduleOfEmailType(type: EmailNotificationType | string): GrantedModuleId | null {
    if (type.startsWith('PM_')) return 'PM';
    return null;
}

/**
 * Whether an email's body may hold what somebody wrote, encrypted at rest
 * everywhere else, as its module says (Islestone module A38a): the outbox drops
 * the body of such an email in the write that settles it SENT. Never for
 * Platform's and GRC's own types.
 */
export async function clearsBodyOnceSent(type: EmailNotificationType | string): Promise<boolean> {
    if (moduleOfEmailType(type) !== 'PM') return false;
    const { PM_BODY_CLEARED_ONCE_SENT } = await import('@/lib/modules/pm/emails');
    return (PM_BODY_CLEARED_ONCE_SENT as readonly string[]).includes(type);
}

/** A queued module email as it leaves: whom it is to, what it is about (its key) and its body. */
export interface OutgoingModuleEmail {
    readonly tenantId: string;
    readonly type: EmailNotificationType | string;
    readonly toEmail: string;
    readonly dedupeKey: string;
    readonly bodyText: string;
    readonly bodyHtml: string | null;
}

/** What a module makes of such an email: why it is not sent, or its body, the files it carries, and whether the workspace's compliance mailbox gets its copy. */
export type ModuleEmailAtSend =
    | { readonly refused: string }
    | { readonly refused: null; readonly bodyText: string; readonly bodyHtml: string | null; readonly attachments: EmailAttachment[]; readonly complianceCopy: boolean };

/**
 * A module's last word on one of its emails, once the outbox has claimed it and
 * before it is sent (Islestone module A33e): whether its reader may still read what
 * it is about, and a file the email carries and no row holds. `null` for an email
 * that leaves as it was written: every one of Platform's and GRC's, and most of a
 * module's. It throws when it cannot say, and the outbox tries again.
 */
export async function finishModuleEmail(row: OutgoingModuleEmail): Promise<ModuleEmailAtSend | null> {
    if (moduleOfEmailType(row.type) !== 'PM') return null;
    const { finishPmEmail } = await import('@/lib/modules/pm/emails');
    return finishPmEmail(row);
}

export function isModuleEmailPayload(payload: unknown): payload is ModuleEmailPayload {
    if (typeof payload !== 'object' || payload === null) return false;
    const p = payload as { module?: unknown; fields?: unknown };
    return typeof p.module === 'string' && typeof p.fields === 'object' && p.fields !== null;
}

/**
 * The message for a module's email type, or `null` when the type is not a
 * module's. A module's type with a payload that is not that module's is a
 * programming error and throws.
 */
export async function buildModuleEmail(type: EmailNotificationType, payload: unknown, locale: Locale): Promise<ModuleEmailContent | null> {
    const owner = moduleOfEmailType(type);
    if (owner === null) return null;
    if (!isModuleEmailPayload(payload) || payload.module !== owner) throw new Error(`Email type ${type} needs a ${owner} payload`);
    switch (owner) {
        case 'PM': {
            const { buildPmEmail } = await import('@/lib/modules/pm/emails');
            return buildPmEmail(type, payload.fields, locale);
        }
        default:
            throw new Error(`Module ${owner} declares no email templates`);
    }
}
