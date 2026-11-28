/**
 * The three emails a leaver disable can produce, and what they are allowed to
 * say.
 *
 * ═══ THE IDENTIFIER RULE ═══
 *
 * None of these bodies carries a directory account identifier — no
 * `externalUserId`, no UPN, no `sAMAccountName`, no distinguished name, and
 * obviously no token or password. That is a deliberate constraint rather than
 * an oversight, and it survives review only if the reason is written down:
 *
 *   - Half of an offboarding email's recipients are line managers, who are not
 *     tenant members and often have no login here at all. Email is the
 *     least-controlled surface this product writes to: it is forwarded, quoted
 *     into tickets, and retained in mailboxes we do not administer.
 *   - `sAMAccountName` and UPN read as usernames. A message pairing "this
 *     person has left" with a username is one plausible-looking sentence away
 *     from a phishing template, and it arrives from a sender the recipient
 *     already trusts.
 *   - Nothing is lost. IT identifies the row by the JOURNAL REFERENCE, which
 *     resolves to provider + account + captured prior state for anybody who can
 *     already read the journal — exactly the audience allowed to see it.
 *
 * So the bodies name the WORKER (HR-domain identity, already known to both
 * audiences) and the PROVIDER, and hand over an opaque journal id for
 * everything else.
 *
 * ═══ WHY A MANAGER VARIANT AND AN IT VARIANT, NOT ONE MAIL ═══
 *
 * They differ in what the reader can do. IT can re-run the pass, re-consent the
 * application, disable the account by hand in AD, or restore it from the
 * captured prior state. A manager can do exactly one thing — confirm the person
 * has in fact left, or say "no, they have not" — and their variant is shaped
 * around that single question. It also carries no links: a manager with no
 * membership follows a `/t/<slug>/admin/...` link into a 403, which reads as a
 * broken system at the worst possible moment.
 *
 * @module notifications/leaver-templates
 */
import type { EmailTemplateResult } from './templates';
import { appLink } from './app-link';
import { htmlMessage, type EmailWording } from './email-wording';

/** Who is reading. The two audiences get materially different bodies. */
export type LeaverAudience = 'IT' | 'MANAGER';

/** Fields every leaver mail shares. */
interface LeaverPayloadBase {
    /** Display name for the greeting. Never an account identifier. */
    recipientName: string;
    audience: LeaverAudience;
    /** The departing worker's HR display name. */
    workerName: string;
    /** `entra-id`, `active-directory`, … — a directory, not an account. */
    provider: string;
    /** ISO-8601 instant the outcome was decided. */
    occurredAt: string;
    /**
     * Tenant slug for the roster link, or null when the caller could not
     * resolve one. Null means the link is OMITTED — a `/t/null/...` href is a
     * worse answer than no href — and only the IT variant links at all.
     */
    tenantSlug: string | null;
}

export interface IdentityLeaverDisabledPayload extends LeaverPayloadBase {
    /** The journal row holding the captured prior state. Always present here. */
    journalRef: string;
    /**
     * How we know. `DIRECT` = this pass performed the write and the provider
     * acknowledged it. `RECONCILED` = an earlier write never reported back, and
     * a later read observed the account disabled, which settled it.
     *
     * The distinction is in the body because a RECONCILED mail is frequently
     * the SECOND mail about the same account — it answers an UNCONFIRMED one
     * somebody is already holding — and a body reading "we have disabled the
     * account" would look like a duplicate of an event that happened once.
     */
    confirmation: 'DIRECT' | 'RECONCILED';
}

export interface IdentityLeaverUnconfirmedPayload extends LeaverPayloadBase {
    journalRef: string;
    /** The provider-side reason, sanitised and clamped by the caller. */
    detail: string;
}

export interface IdentityLeaverNeedsActionPayload extends LeaverPayloadBase {
    /** Why the account is still live. */
    outcome: 'REFUSED_TARGET' | 'FAILED';
    /** The refusal text, sanitised and clamped by the caller. */
    detail: string;
    /**
     * Null for a refusal decided before any write was journalled — a
     * REFUSED_TARGET never reaches `beginWrite`, so there is no row to quote,
     * and printing a reference anyway would send an operator looking for a
     * record that does not exist.
     */
    journalRef: string | null;
}

/**
 * Where an operator can see the account's current synced state.
 *
 * Absolute, through `appLink` (#4130, #5305): a relative href in an email
 * resolves against nothing in the mail client, so the link did not open.
 */
function rosterLink(tenantSlug: string | null): string | null {
    return tenantSlug ? appLink(`/t/${tenantSlug}/admin/integrations/identity-accounts`) : null;
}

/**
 * The reversal instruction, in the only honest form available today.
 *
 * There is no self-service restore screen in the product, and inventing a URL
 * for one would produce a 404 at the exact moment an operator is trying to undo
 * a disable. So the mail hands over the durable handle — the journal reference —
 * and states plainly what it is good for. The capture is what makes the write
 * reversible; the reference is how somebody reaches it.
 */
function reversalLines(w: EmailWording, journalRef: string): string[] {
    return [w.t('leaver.reversalHeading'), w.t('leaver.reversalText', { ref: journalRef })];
}

function reversalHtml(w: EmailWording, journalRef: string): string {
    return `
  <p style="color: #444; line-height: 1.5;">${htmlMessage(w.t, 'leaver.reversalHtml', {
      label: `<strong>${escapeHtml(w.t('leaver.reversalHeading'))}</strong>`,
      ref: `<code style="background:#f4f6fa;padding:2px 6px;border-radius:4px;">${escapeHtml(journalRef)}</code>`,
  }, escapeHtml)}</p>`;
}

const JOURNAL_CODE = (ref: string) => `<code style="background:#fff;padding:2px 6px;border-radius:4px;">${escapeHtml(ref)}</code>`;

function rosterButton(w: EmailWording, link: string | null): string {
    return link
        ? `<a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(w.t('leaver.rosterButton'))}</a>`
        : '';
}

// ─── Disabled ───

export function buildIdentityLeaverDisabledEmail(
    payload: IdentityLeaverDisabledPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { recipientName, audience, workerName, provider, occurredAt, journalRef, confirmation } =
        payload;
    const { t } = w;
    const link = rosterLink(payload.tenantSlug);
    const happened = t(`leaver.happened.${confirmation}`, { provider });
    const worker = `<strong>${escapeHtml(workerName)}</strong>`;

    if (audience === 'MANAGER') {
        return {
            subject: t('leaver.disabledManagerSubject', { worker: workerName, provider }),
            bodyText: [
                t('common.greeting', { name: recipientName }),
                '',
                t('leaver.disabledManagerBody', { worker: workerName, happened, at: occurredAt }),
                '',
                t('leaver.disabledManagerNoteText', { worker: workerName }),
                '',
                t('common.signOff'),
            ].join('\n'),
            bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('leaver.disabledManagerHeading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'leaver.disabledManagerBody', { worker, happened: escapeHtml(happened), at: escapeHtml(occurredAt) }, escapeHtml)}</p>
  <p style="color: #666; line-height: 1.5;">${escapeHtml(t('leaver.disabledManagerNoteHtml', { worker: workerName }))}</p>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
        };
    }

    return {
        subject: t('leaver.disabledItSubject', { worker: workerName, provider }),
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            t('leaver.disabledItBody', { worker: workerName, happened, at: occurredAt }),
            '',
            t('leaver.directory', { provider }),
            t('leaver.journal', { ref: journalRef }),
            ...(link ? ['', t('leaver.rosterText', { link })] : []),
            '',
            ...reversalLines(w, journalRef),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('leaver.disabledItHeading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'leaver.disabledItBody', { worker, happened: escapeHtml(happened), at: escapeHtml(occurredAt) }, escapeHtml)}</p>
  <div style="background: #f4f6fa; border-left: 4px solid #4f46e5; padding: 12px 16px; margin: 16px 0; border-radius: 4px; color:#444;">
    ${htmlMessage(t, 'leaver.directory', { provider: `<strong>${escapeHtml(provider)}</strong>` }, escapeHtml)}<br/>
    ${htmlMessage(t, 'leaver.journal', { ref: JOURNAL_CODE(journalRef) }, escapeHtml)}
  </div>
  ${rosterButton(w, link)}
  ${reversalHtml(w, journalRef)}
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Unconfirmed (INDETERMINATE) ───

export function buildIdentityLeaverUnconfirmedEmail(
    payload: IdentityLeaverUnconfirmedPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { recipientName, audience, workerName, provider, occurredAt, journalRef, detail } =
        payload;
    const { t } = w;
    const link = rosterLink(payload.tenantSlug);
    const values = { worker: workerName, provider, at: occurredAt };
    const htmlValues = { worker: `<strong>${escapeHtml(workerName)}</strong>`, provider: escapeHtml(provider), at: escapeHtml(occurredAt) };

    if (audience === 'MANAGER') {
        return {
            subject: t('leaver.unconfirmedManagerSubject', values),
            bodyText: [
                t('common.greeting', { name: recipientName }),
                '',
                t('leaver.unconfirmedManagerBodyText', values),
                '',
                t('leaver.unconfirmedManagerNoteText', { worker: workerName }),
                '',
                t('common.signOff'),
            ].join('\n'),
            bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #b45309; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('leaver.unconfirmedManagerHeading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'leaver.unconfirmedManagerBodyHtml', htmlValues, escapeHtml)}</p>
  <p style="color: #666; line-height: 1.5;">${escapeHtml(t('leaver.unconfirmedManagerNoteHtml', { worker: workerName }))}</p>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
        };
    }

    return {
        subject: t('leaver.unconfirmedItSubject', values),
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            t('leaver.unconfirmedItBodyText', values),
            '',
            t('leaver.providerDetail', { detail }),
            t('leaver.journal', { ref: journalRef }),
            ...(link ? ['', t('leaver.rosterText', { link })] : []),
            '',
            t('leaver.whatToDo'),
            t('leaver.step1Text', { provider }),
            t('leaver.step2Text'),
            t('leaver.step3Text'),
            '',
            ...reversalLines(w, journalRef),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #b45309; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('leaver.unconfirmedItHeading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'leaver.unconfirmedItBodyHtml', htmlValues, escapeHtml)}</p>
  <div style="background: #fffbeb; border-left: 4px solid #f59e0b; padding: 12px 16px; margin: 16px 0; border-radius: 4px; color:#444;">
    ${escapeHtml(t('leaver.providerDetail', { detail }))}<br/>
    ${htmlMessage(t, 'leaver.journal', { ref: JOURNAL_CODE(journalRef) }, escapeHtml)}
  </div>
  <ol style="color: #444; line-height: 1.6;">
    <li>${escapeHtml(t('leaver.step1Html', { provider }))}</li>
    <li>${escapeHtml(t('leaver.step2Html'))}</li>
    <li>${escapeHtml(t('leaver.step3Html'))}</li>
  </ol>
  ${rosterButton(w, link)}
  ${reversalHtml(w, journalRef)}
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Needs action (REFUSED_TARGET / FAILED) ───

export function buildIdentityLeaverNeedsActionEmail(
    payload: IdentityLeaverNeedsActionPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { recipientName, workerName, provider, occurredAt, outcome, detail, journalRef } = payload;
    const { t } = w;
    const link = rosterLink(payload.tenantSlug);

    // Both outcomes mean the same thing to the reader — the account is still
    // live and nothing further happens on its own — but the next action differs,
    // so the sentence names which one it was rather than flattening them.
    const headline = t(`leaver.headline.${outcome}`);
    const values = { worker: workerName, provider, at: occurredAt, headline };

    return {
        subject: t('leaver.needsActionSubject', values),
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            t('leaver.needsActionBodyText', values),
            '',
            t('leaver.stillLive'),
            '',
            t('leaver.reason', { detail }),
            ...(journalRef ? [t('leaver.journal', { ref: journalRef })] : []),
            ...(link ? ['', t('leaver.rosterText', { link })] : []),
            '',
            t('leaver.fixText'),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #b45309; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('leaver.needsActionHeading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'leaver.needsActionBodyHtml', {
      worker: `<strong>${escapeHtml(workerName)}</strong>`,
      provider: escapeHtml(provider),
      at: escapeHtml(occurredAt),
      headline: escapeHtml(headline),
  }, escapeHtml)}</p>
  <div style="background: #fffbeb; border-left: 4px solid #f59e0b; padding: 12px 16px; margin: 16px 0; border-radius: 4px; color:#444;">
    ${escapeHtml(t('leaver.reason', { detail }))}${journalRef ? `<br/>${htmlMessage(t, 'leaver.journal', { ref: JOURNAL_CODE(journalRef) }, escapeHtml)}` : ''}
  </div>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('leaver.fixHtml'))}</p>
  ${rosterButton(w, link)}
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

/**
 * Local rather than shared, matching `digest-templates.ts`, which carries its
 * own copy for the same reason: these builders are the only consumers, and one
 * escaper exported across template modules invites a future "improvement" that
 * widens it for a single caller and silently loosens every other.
 */
function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}
