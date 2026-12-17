/**
 * Email template builders for each EmailNotificationType.
 * Returns { subject, bodyText, bodyHtml } for each type.
 *
 * Every link into the app goes through `appLink`, which makes it absolute
 * against `APP_URL` (#4130): a relative href does not open from a mail client.
 */
import type { WorkspaceTranslator } from '@/lib/i18n/workspace-text';
import { localizeContentText } from '@/lib/content-i18n/dictionary';
import { DEFAULT_LOCALE, type Locale } from '@/lib/locale-constants';
import { appLink } from './app-link';
import { catalogueText, emailDate, htmlMessage, type EmailWording } from './email-wording';

export interface EmailTemplateResult {
    subject: string;
    bodyText: string;
    bodyHtml: string;
}

// ─── Task Assigned ───

export interface TaskAssignedPayload {
    taskTitle: string;
    taskKey?: string | null;
    taskType: string;
    assigneeName: string;
    assignerName?: string;
    tenantSlug: string;
}

/**
 * The catalogue namespace this email's wording lives in. The email is written
 * in the WORKSPACE's default language (owner decision 2026-11-25): there is no
 * per-person locale, and an outbox row is sent exactly as it was rendered, so
 * the language is chosen once, at enqueue (`enqueueEmail`), from
 * `Tenant.defaultLocale`. The English catalogue reproduces the email as it
 * was before, byte for byte, task type spelling included.
 */
export const TASK_ASSIGNED_EMAIL_NAMESPACE = 'workspaceText.taskAssignedEmail';

/** The task types the catalogue words; any other value is shown as before. */
const WORDED_TASK_TYPES: ReadonlySet<string> = new Set([
    'AUDIT_FINDING',
    'CONTROL_GAP',
    'INCIDENT',
    'IMPROVEMENT',
    'TASK',
]);

/**
 * `t` is a translator over `TASK_ASSIGNED_EMAIL_NAMESPACE` in the workspace's
 * language (`workspaceTranslator`). Only the product's own wording is
 * translated: the task key and title and the people's names are data and go
 * out as written.
 */
export function buildTaskAssignedEmail(
    payload: TaskAssignedPayload,
    t: WorkspaceTranslator,
    locale: Locale = DEFAULT_LOCALE,
): EmailTemplateResult {
    const { taskKey, taskType, assigneeName, assignerName, tenantSlug } = payload;
    // A task installed from a catalogue keeps its English title until somebody
    // renames it; it reads in the workspace's language like the rest (#5996).
    const taskTitle = localizeContentText(locale, payload.taskTitle);
    const keyLabel = taskKey ? `[${taskKey}] ` : '';
    const link = appLink(`/t/${tenantSlug}/tasks`);
    const type = WORDED_TASK_TYPES.has(taskType) ? t(`type.${taskType}`) : taskType.toLowerCase();
    const assignedKey = assignerName ? 'assignedBy' : 'assigned';

    return {
        subject: t('subject', { task: `${keyLabel}${taskTitle}` }),
        bodyText: [
            t('greeting', { name: assigneeName }),
            '',
            t(assignedKey, { type, assigner: assignerName ?? '' }),
            '',
            `  ${keyLabel}${taskTitle}`,
            '',
            t('viewText', { link }),
            '',
            t('signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('heading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'greeting', { name: escapeHtml(assigneeName) }, escapeHtml)}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, assignedKey, {
      type: `<strong>${escapeHtml(type)}</strong>`,
      assigner: `<strong>${escapeHtml(assignerName ?? '')}</strong>`,
  }, escapeHtml)}</p>
  <div style="background: #f4f6fa; border-left: 4px solid #4f46e5; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
    <strong>${escapeHtml(keyLabel)}${escapeHtml(taskTitle)}</strong>
  </div>
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('viewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Task Assigned — bulk digest ───

/**
 * ONE email for everything a bulk Assign handed one person (#4278). The
 * single-task email per task would be N near-identical mails for one click;
 * no email at all left the assignee to find the work by chance. Sent only
 * when the action newly assigned two or more tasks to them — exactly one
 * goes out as the ordinary `buildTaskAssignedEmail`.
 */
export interface TaskAssignedDigestPayload {
    tasks: Array<{ taskTitle: string; taskKey?: string | null; taskType: string }>;
    assigneeName: string;
    assignerName?: string;
    tenantSlug: string;
}

/**
 * Written in the workspace's default language, as the single-task email is
 * (owner decision 2026-11-25): the language a person reads must not depend on
 * whether their tasks arrived one at a time or in one bulk Assign. `t` is the
 * same translator over `TASK_ASSIGNED_EMAIL_NAMESPACE`. A digest always names
 * two or more tasks, so its sentences carry no plural forms.
 */
export function buildTaskAssignedDigestEmail(
    payload: TaskAssignedDigestPayload,
    t: WorkspaceTranslator,
    locale: Locale = DEFAULT_LOCALE,
): EmailTemplateResult {
    const { tasks, assigneeName, assignerName, tenantSlug } = payload;
    const count = tasks.length;
    const link = appLink(`/t/${tenantSlug}/tasks`);
    const assignedKey = assignerName ? 'digestAssignedBy' : 'digestAssigned';
    const line = (task: TaskAssignedDigestPayload['tasks'][number]) =>
        `${task.taskKey ? `[${task.taskKey}] ` : ''}${localizeContentText(locale, task.taskTitle)}`;

    return {
        subject: t('digestSubject', { count }),
        bodyText: [
            t('greeting', { name: assigneeName }),
            '',
            t(assignedKey, { count, assigner: assignerName ?? '' }),
            '',
            ...tasks.map((task) => `  ${line(task)}`),
            '',
            t('viewText', { link }),
            '',
            t('signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('digestSubject', { count }))}</h2>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'greeting', { name: escapeHtml(assigneeName) }, escapeHtml)}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, assignedKey, {
      count: `<strong>${count}</strong>`,
      assigner: `<strong>${escapeHtml(assignerName ?? '')}</strong>`,
  }, escapeHtml)}</p>
  <div style="background: #f4f6fa; border-left: 4px solid #4f46e5; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
    ${tasks.map((task) => `<div style="padding: 2px 0;"><strong>${escapeHtml(line(task))}</strong></div>`).join('\n    ')}
  </div>
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('viewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Evidence Expiring ───

export interface EvidenceExpiringPayload {
    evidenceTitle: string;
    daysRemaining: number;
    retentionUntil: string;
    controlName?: string | null;
    recipientName: string;
    tenantSlug: string;
}

export function buildEvidenceExpiringEmail(payload: EvidenceExpiringPayload, w: EmailWording): EmailTemplateResult {
    const { daysRemaining, retentionUntil, recipientName, tenantSlug } = payload;
    const { t } = w;
    const evidenceTitle = payload.evidenceTitle;
    const controlName = catalogueText(w, payload.controlName);
    const urgency = daysRemaining <= 7 ? '⚠️ ' : '';
    const link = appLink(`/t/${tenantSlug}/evidence`);
    const days = t('common.dayCount', { count: daysRemaining });
    const quotedTitle = t('common.quoted', { text: evidenceTitle });

    return {
        subject: t('evidenceExpiring.subject', { urgency, days, title: evidenceTitle }),
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            t('evidenceExpiring.body', { title: quotedTitle, days, until: retentionUntil }),
            ...(controlName ? [t('evidenceExpiring.control', { control: controlName })] : []),
            '',
            t('evidenceExpiring.action'),
            '',
            t('evidenceExpiring.viewText', { link }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('evidenceExpiring.heading', { urgency }))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'evidenceExpiring.body', {
      title: `<strong>${escapeHtml(quotedTitle)}</strong>`,
      days: `<strong>${escapeHtml(days)}</strong>`,
      until: escapeHtml(retentionUntil),
  }, escapeHtml)}</p>
  ${controlName ? `<p style="color: #666; line-height: 1.5;">${htmlMessage(t, 'evidenceExpiring.control', { control: `<strong>${escapeHtml(controlName)}</strong>` }, escapeHtml)}</p>` : ''}
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('evidenceExpiring.action'))}</p>
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('evidenceExpiring.viewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Policy Approval Requested ───

export interface PolicyApprovalRequestedPayload {
    policyTitle: string;
    requesterName: string;
    approverName: string;
    versionNumber?: number;
    tenantSlug: string;
}

export function buildPolicyApprovalRequestedEmail(payload: PolicyApprovalRequestedPayload, w: EmailWording): EmailTemplateResult {
    const { requesterName, approverName, versionNumber, tenantSlug } = payload;
    const { t } = w;
    const policyTitle = catalogueText(w, payload.policyTitle);
    const versionLabel = versionNumber ? t('common.version', { number: versionNumber }) : '';
    const link = appLink(`/t/${tenantSlug}/policies`);

    return {
        subject: t('policyApprovalRequested.subject', { policy: `${policyTitle}${versionLabel}` }),
        bodyText: [
            t('common.greeting', { name: approverName }),
            '',
            t('policyApprovalRequested.requested', { requester: requesterName }),
            '',
            `  ${policyTitle}${versionLabel}`,
            '',
            t('policyApprovalRequested.action'),
            '',
            t('policyApprovalRequested.viewText', { link }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('policyApprovalRequested.heading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: approverName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'policyApprovalRequested.requested', { requester: `<strong>${escapeHtml(requesterName)}</strong>` }, escapeHtml)}</p>
  <div style="background: #f4f6fa; border-left: 4px solid #f59e0b; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
    <strong>${escapeHtml(policyTitle)}${escapeHtml(versionLabel)}</strong>
  </div>
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('policyApprovalRequested.viewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Policy Approved / Rejected ───

export interface PolicyDecisionPayload {
    policyTitle: string;
    decision: 'APPROVED' | 'REJECTED';
    deciderName: string;
    requesterName: string;
    comment?: string | null;
    tenantSlug: string;
}

export function buildPolicyDecisionEmail(payload: PolicyDecisionPayload, w: EmailWording): EmailTemplateResult {
    const { decision, deciderName, requesterName, comment, tenantSlug } = payload;
    const { t } = w;
    const policyTitle = catalogueText(w, payload.policyTitle);
    const isApproved = decision === 'APPROVED';
    const emoji = isApproved ? '✅' : '❌';
    const word = t(`policyDecision.decision.${decision}`);
    const quotedPolicy = t('common.quoted', { text: policyTitle });
    const link = appLink(`/t/${tenantSlug}/policies`);

    return {
        subject: `${emoji} ${t(`policyDecision.subject.${decision}`, { policy: policyTitle })}`,
        bodyText: [
            t('common.greeting', { name: requesterName }),
            '',
            t('policyDecision.body', { policy: quotedPolicy, decision: word, decider: deciderName }),
            ...(comment ? [``, t('policyDecision.comment', { comment })] : []),
            '',
            t('policyDecision.viewText', { link }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${emoji} ${escapeHtml(t(`policyDecision.heading.${decision}`))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: requesterName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'policyDecision.body', {
      policy: `<strong>${escapeHtml(quotedPolicy)}</strong>`,
      decision: `<strong>${escapeHtml(word)}</strong>`,
      decider: escapeHtml(deciderName),
  }, escapeHtml)}</p>
  ${comment ? `<div style="background: #f4f6fa; border-left: 4px solid ${isApproved ? '#10b981' : '#ef4444'}; padding: 12px 16px; margin: 16px 0; border-radius: 4px;"><em>${escapeHtml(comment)}</em></div>` : ''}
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('policyDecision.viewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Vendor assessment invitation (Epic G-3) ───

export interface VendorAssessmentInvitationPayload {
    /// Vendor / org name to address — falls back to "Vendor team".
    recipientName: string;
    /// Free-text vendor name shown in the body.
    vendorName: string;
    /// Template name for context.
    templateName: string;
    /// The full external response URL — INCLUDES the raw token.
    /// This is the only place the raw token ever appears, so the
    /// caller is responsible for ensuring it's transmitted only via
    /// the email body and never logged elsewhere.
    responseUrl: string;
    /// ISO timestamp the link expires (formatted in the body).
    expiresAtIso: string;
    /// Optional inviter name for the by-line.
    inviterName?: string;
}

export function buildVendorAssessmentInvitationEmail(
    payload: VendorAssessmentInvitationPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { recipientName, vendorName, responseUrl, expiresAtIso, inviterName } = payload;
    const { t } = w;
    const templateName = catalogueText(w, payload.templateName);
    const expiresFormatted = emailDate(w.locale, expiresAtIso);
    const received = inviterName
        ? t('vendorAssessment.receivedFrom', { inviter: inviterName })
        : t('vendorAssessment.received');

    return {
        subject: t('vendorAssessment.invitationSubject', { template: templateName }),
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            received,
            '',
            ...vendorAssessmentLines(w, vendorName, templateName, expiresFormatted),
            '',
            t('vendorAssessment.openText', { link: responseUrl }),
            '',
            t('vendorAssessment.singleUseText'),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">📋 ${escapeHtml(t('vendorAssessment.invitationHeading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${inviterName
      ? htmlMessage(t, 'vendorAssessment.receivedFrom', { inviter: `<strong>${escapeHtml(inviterName)}</strong>` }, escapeHtml)
      : escapeHtml(received)}</p>
  ${vendorAssessmentTable(w, vendorName, templateName, expiresFormatted)}
  <a href="${escapeHtml(responseUrl)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('vendorAssessment.openButton'))}</a>
  <p style="color: #888; font-size: 12px; line-height: 1.5; margin-top: 16px;">${escapeHtml(t('vendorAssessment.singleUseHtml'))}</p>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

/** The vendor / template / expiry lines both questionnaire emails carry. */
function vendorAssessmentLines(w: EmailWording, vendorName: string, templateName: string, expires: string): string[] {
    return [
        w.t('vendorAssessment.vendorLine', { value: vendorName }),
        w.t('vendorAssessment.templateLine', { value: templateName }),
        w.t('vendorAssessment.expiresLine', { value: expires }),
    ];
}

function vendorAssessmentTable(w: EmailWording, vendorName: string, templateName: string, expires: string): string {
    const { t } = w;
    return `<table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
    <tr><td style="color: #888; padding: 4px 0; width: 100px;">${escapeHtml(t('vendorAssessment.vendorLabel'))}</td><td style="color: #444;"><strong>${escapeHtml(vendorName)}</strong></td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('vendorAssessment.templateLabel'))}</td><td style="color: #444;">${escapeHtml(templateName)}</td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('vendorAssessment.expiresLabel'))}</td><td style="color: #444;">${escapeHtml(expires)}</td></tr>
  </table>`;
}

// ─── Vendor assessment reminder (Epic G-3 prompt 8) ───

export interface VendorAssessmentReminderPayload {
    recipientName: string;
    vendorName: string;
    templateName: string;
    responseUrl: string;
    expiresAtIso: string;
    inviterName?: string;
}

export function buildVendorAssessmentReminderEmail(
    payload: VendorAssessmentReminderPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { recipientName, vendorName, responseUrl, expiresAtIso, inviterName } = payload;
    const { t } = w;
    const templateName = catalogueText(w, payload.templateName);
    const expiresFormatted = emailDate(w.locale, expiresAtIso);
    const reminder = inviterName
        ? t('vendorAssessment.reminderFrom', { inviter: inviterName })
        : t('vendorAssessment.reminder');

    return {
        subject: t('vendorAssessment.reminderSubject', { template: templateName }),
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            reminder,
            '',
            ...vendorAssessmentLines(w, vendorName, templateName, expiresFormatted),
            '',
            t('vendorAssessment.openText', { link: responseUrl }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('vendorAssessment.reminderHeading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${inviterName
      ? htmlMessage(t, 'vendorAssessment.reminderFrom', { inviter: `<strong>${escapeHtml(inviterName)}</strong>` }, escapeHtml)
      : escapeHtml(reminder)}</p>
  ${vendorAssessmentTable(w, vendorName, templateName, expiresFormatted)}
  <a href="${escapeHtml(responseUrl)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('vendorAssessment.openButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Vendor assessment submitted (Epic G-3 prompt 8) ───

export interface VendorAssessmentSubmittedPayload {
    /// Internal admin who initiated the assessment.
    requesterName: string;
    vendorName: string;
    templateName: string;
    submittedAtIso: string;
    /// Internal review-page URL (not the external respondent link).
    reviewUrl: string;
    /// Auto-computed score at submit time. Reviewer may override.
    submittedScore: number;
}

export function buildVendorAssessmentSubmittedEmail(
    payload: VendorAssessmentSubmittedPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { requesterName, vendorName, submittedAtIso, reviewUrl, submittedScore } = payload;
    const { t } = w;
    const templateName = catalogueText(w, payload.templateName);
    const quotedTemplate = t('common.quoted', { text: templateName });
    const ts = emailDate(w.locale, submittedAtIso);

    return {
        subject: t('vendorAssessment.submittedSubject', { vendor: vendorName }),
        bodyText: [
            t('common.greeting', { name: requesterName }),
            '',
            t('vendorAssessment.submitted', { vendor: vendorName, template: quotedTemplate }),
            '',
            t('vendorAssessment.submittedLine', { value: ts }),
            t('vendorAssessment.autoScoreLine', { value: String(submittedScore) }),
            '',
            t('vendorAssessment.reviewText', { link: reviewUrl }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('vendorAssessment.submittedHeading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: requesterName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'vendorAssessment.submitted', {
      vendor: `<strong>${escapeHtml(vendorName)}</strong>`,
      template: `<strong>${escapeHtml(quotedTemplate)}</strong>`,
  }, escapeHtml)}</p>
  <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
    <tr><td style="color: #888; padding: 4px 0; width: 120px;">${escapeHtml(t('vendorAssessment.submittedLabel'))}</td><td style="color: #444;">${escapeHtml(ts)}</td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('vendorAssessment.autoScoreLabel'))}</td><td style="color: #444;"><strong>${submittedScore}</strong></td></tr>
  </table>
  <a href="${escapeHtml(reviewUrl)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('vendorAssessment.reviewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Vendor assessment reviewed (Epic G-3 prompt 8) ───

export interface VendorAssessmentReviewedPayload {
    recipientName: string;
    vendorName: string;
    templateName: string;
    reviewedAtIso: string;
    finalScore: number;
    finalRating: string | null;
    /// Internal review-page URL.
    reviewUrl: string;
}

export function buildVendorAssessmentReviewedEmail(
    payload: VendorAssessmentReviewedPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { recipientName, vendorName, reviewedAtIso, finalScore, finalRating, reviewUrl } = payload;
    const { t } = w;
    const templateName = catalogueText(w, payload.templateName);
    const quotedTemplate = t('common.quoted', { text: templateName });
    const ts = emailDate(w.locale, reviewedAtIso);
    const rating = finalRating && RATINGS.has(finalRating) ? t(`vendorAssessment.rating.${finalRating}`) : finalRating;

    return {
        subject: t('vendorAssessment.reviewedSubject', { vendor: vendorName }),
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            t('vendorAssessment.reviewed', { template: quotedTemplate, vendor: vendorName }),
            '',
            t('vendorAssessment.reviewedLine', { value: ts }),
            t('vendorAssessment.finalScoreLine', { value: String(finalScore) }),
            ...(rating ? [t('vendorAssessment.ratingLine', { value: rating })] : []),
            '',
            t('vendorAssessment.openReviewText', { link: reviewUrl }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('vendorAssessment.reviewedHeading'))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'vendorAssessment.reviewed', {
      template: `<strong>${escapeHtml(quotedTemplate)}</strong>`,
      vendor: `<strong>${escapeHtml(vendorName)}</strong>`,
  }, escapeHtml)}</p>
  <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
    <tr><td style="color: #888; padding: 4px 0; width: 120px;">${escapeHtml(t('vendorAssessment.reviewedLabel'))}</td><td style="color: #444;">${escapeHtml(ts)}</td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('vendorAssessment.finalScoreLabel'))}</td><td style="color: #444;"><strong>${finalScore}</strong></td></tr>
    ${rating ? `<tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('vendorAssessment.ratingLabel'))}</td><td style="color: #444;"><strong>${escapeHtml(rating)}</strong></td></tr>` : ''}
  </table>
  <a href="${escapeHtml(reviewUrl)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('vendorAssessment.openReviewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

/** The ratings the catalogue words; any other value is shown as stored. */
const RATINGS: ReadonlySet<string> = new Set(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);

// ─── Access Review Reminder (Epic G-4) ───

export interface AccessReviewReminderPayload {
    reviewerName: string;
    campaignName: string;
    /// "tomorrow", "in 5 days", "today", "overdue by 2 days", …
    daysUntilDue: number;
    pendingDecisions: number;
    totalDecisions: number;
    tenantSlug: string;
    accessReviewId: string;
}

export function buildAccessReviewReminderEmail(
    payload: AccessReviewReminderPayload,
    w: EmailWording,
): EmailTemplateResult {
    const {
        reviewerName,
        campaignName,
        daysUntilDue,
        pendingDecisions,
        totalDecisions,
        tenantSlug,
        accessReviewId,
    } = payload;
    const { t } = w;

    const link = appLink(`/t/${tenantSlug}/access-reviews/${accessReviewId}`);
    const dueLabel =
        daysUntilDue < 0
            ? t('accessReview.overdueBy', { days: Math.abs(daysUntilDue) })
            : daysUntilDue === 0
                ? t('accessReview.dueToday')
                : daysUntilDue === 1
                    ? t('accessReview.dueTomorrow')
                    : t('accessReview.dueIn', { days: daysUntilDue });
    const urgency = daysUntilDue <= 1 ? '⏰ ' : '';

    return {
        subject: t('accessReview.reminderSubject', { urgency, due: dueLabel, campaign: campaignName }),
        bodyText: [
            t('common.greeting', { name: reviewerName }),
            '',
            t('accessReview.reminder', { due: dueLabel }),
            '',
            t('accessReview.campaignLine', { value: campaignName }),
            t('accessReview.pendingLine', { pending: pendingDecisions, total: totalDecisions }),
            '',
            t('accessReview.openText', { link }),
            '',
            t('accessReview.reminderFooterText'),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('accessReview.reminderHeading', { due: dueLabel }))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: reviewerName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'accessReview.reminder', { due: `<strong>${escapeHtml(dueLabel)}</strong>` }, escapeHtml)}</p>
  <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
    <tr><td style="color: #888; padding: 4px 0; width: 160px;">${escapeHtml(t('accessReview.campaignLabel'))}</td><td style="color: #444;"><strong>${escapeHtml(campaignName)}</strong></td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('accessReview.pendingLabel'))}</td><td style="color: #444;">${htmlMessage(t, 'accessReview.pendingValue', { pending: `<strong>${pendingDecisions}</strong>` }, escapeHtml, { total: totalDecisions })}</td></tr>
  </table>
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('accessReview.openButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('accessReview.reminderFooterHtml'))}</p>
  <p style="color: #999; font-size: 12px; margin-top: 8px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Access Review Overdue Escalation (Audit Coherence S7) ───

export interface AccessReviewOverdueEscalationPayload {
    adminName: string;
    campaignName: string;
    /// Always positive — the cron only fires after the campaign
    /// is past the grace tail.
    daysOverdue: number;
    pendingDecisions: number;
    totalDecisions: number;
    tenantSlug: string;
    accessReviewId: string;
    reviewerName: string;
    /// Null when the assigned reviewer was an offboarded user
    /// whose email is no longer resolvable.
    reviewerEmail: string | null;
    /// Whether the campaign page can change this campaign's reviewer and
    /// due date (`campaignSettingsEditable` — every scope but an agent
    /// recertification). Absent reads as true: a payload queued before the
    /// field existed was for a campaign the page can reassign or not, and
    /// the line it gates is the one fact the reader most needs.
    canReassign?: boolean;
}

export function buildAccessReviewOverdueEscalationEmail(
    payload: AccessReviewOverdueEscalationPayload,
    w: EmailWording,
): EmailTemplateResult {
    const {
        adminName,
        campaignName,
        daysOverdue,
        pendingDecisions,
        totalDecisions,
        tenantSlug,
        accessReviewId,
        reviewerName,
        reviewerEmail,
        canReassign = true,
    } = payload;
    const { t } = w;

    const link = appLink(`/t/${tenantSlug}/access-reviews/${accessReviewId}`);
    const reviewerLine = reviewerEmail
        ? `${reviewerName} (${reviewerEmail})`
        : reviewerName;
    // What an admin can actually do (#4130). This used to offer a "force-close
    // that skips pending verdicts", which never existed — a campaign closes
    // only when every subject has a verdict — and a reassignment, which did
    // not exist either until the campaign page could change the reviewer.
    const options = [
        ...(canReassign ? [t('accessReview.optionReassign')] : []),
        t('accessReview.optionDecide'),
        t('accessReview.optionChase'),
    ];
    const pastDeadline = t('accessReview.pastDeadline', { days: daysOverdue });

    return {
        subject: `⚠️ ${t('accessReview.escalationSubject', { days: daysOverdue, campaign: campaignName })}`,
        bodyText: [
            t('common.greeting', { name: adminName }),
            '',
            t('accessReview.escalation', { overdue: pastDeadline }),
            '',
            t('accessReview.campaignLine', { value: campaignName }),
            t('accessReview.reviewerLine', { value: reviewerLine }),
            t('accessReview.pendingLine', { pending: pendingDecisions, total: totalDecisions }),
            t('accessReview.daysOverdueLine', { value: String(daysOverdue) }),
            '',
            t('accessReview.adminCan'),
            ...options.map((o) => `  - ${o}`),
            '',
            t('accessReview.openText', { link }),
            '',
            t('accessReview.escalationFooterText'),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #b91c1c; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('accessReview.escalationHeading', { days: daysOverdue }))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: adminName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, 'accessReview.escalation', { overdue: `<strong>${escapeHtml(pastDeadline)}</strong>` }, escapeHtml)}</p>
  <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
    <tr><td style="color: #888; padding: 4px 0; width: 160px;">${escapeHtml(t('accessReview.campaignLabel'))}</td><td style="color: #444;"><strong>${escapeHtml(campaignName)}</strong></td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('accessReview.reviewerLabel'))}</td><td style="color: #444;">${escapeHtml(reviewerLine)}</td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('accessReview.pendingLabel'))}</td><td style="color: #444;">${htmlMessage(t, 'accessReview.pendingValue', { pending: `<strong>${pendingDecisions}</strong>` }, escapeHtml, { total: totalDecisions })}</td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('accessReview.daysOverdueLabel'))}</td><td style="color: #b91c1c;"><strong>${daysOverdue}</strong></td></tr>
  </table>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('accessReview.adminCan'))}</p>
  <ul style="color: #444; line-height: 1.5; padding-left: 20px;">${options.map((o) => `<li>${escapeHtml(o)}</li>`).join('')}</ul>
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #b91c1c; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('accessReview.openButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('accessReview.escalationFooterHtml'))}</p>
  <p style="color: #999; font-size: 12px; margin-top: 8px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Exception expiring (Epic G-5) ───

export interface ExceptionExpiringPayload {
    recipientName: string;
    /// Control identity surfaces in the subject + body so the
    /// recipient can identify which exception without opening.
    controlName: string;
    controlCode?: string | null;
    daysRemaining: 30 | 14 | 7;
    expiresAtIso: string;
    tenantSlug: string;
    /// Linked exception id — drops the recipient straight into the
    /// review surface on the control detail page.
    exceptionId: string;
    controlId: string;
}

export function buildExceptionExpiringEmail(
    payload: ExceptionExpiringPayload,
    w: EmailWording,
): EmailTemplateResult {
    const {
        recipientName,
        controlCode,
        daysRemaining,
        expiresAtIso,
        tenantSlug,
        exceptionId,
        controlId,
    } = payload;
    const { t } = w;
    const controlName = catalogueText(w, payload.controlName);
    const link = appLink(`/t/${tenantSlug}/controls/${controlId}#exceptions`);
    const controlLabel = controlCode
        ? `${controlCode} — ${controlName}`
        : controlName;
    const dueLabel = emailDate(w.locale, expiresAtIso);
    const urgency = daysRemaining <= 7 ? '⏰ ' : '';

    return {
        subject: t('exceptionExpiring.subject', { urgency, days: daysRemaining, control: controlLabel }),
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            t('exceptionExpiring.body'),
            '',
            t('exceptionExpiring.controlLine', { value: controlLabel }),
            t('exceptionExpiring.expiresLine', { date: dueLabel, days: daysRemaining }),
            '',
            t('exceptionExpiring.openText', { link }),
            '',
            t('exceptionExpiring.footerText'),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('exceptionExpiring.heading', { days: daysRemaining }))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('exceptionExpiring.body'))}</p>
  <table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
    <tr><td style="color: #888; padding: 4px 0; width: 100px;">${escapeHtml(t('exceptionExpiring.controlLabel'))}</td><td style="color: #444;"><strong>${escapeHtml(controlLabel)}</strong></td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('exceptionExpiring.expiresLabel'))}</td><td style="color: #444;">${htmlMessage(t, 'exceptionExpiring.expiresValue', { date: `<strong>${escapeHtml(dueLabel)}</strong>` }, escapeHtml, { days: daysRemaining })}</td></tr>
    <tr><td style="color: #888; padding: 4px 0;">${escapeHtml(t('exceptionExpiring.exceptionLabel'))}</td><td style="color: #444;">${escapeHtml(exceptionId)}</td></tr>
  </table>
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t('exceptionExpiring.openButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('exceptionExpiring.footerHtml'))}</p>
  <p style="color: #999; font-size: 12px; margin-top: 8px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Evidence requests opened (#6038) ───

/**
 * One email per requestee per opening act, listing every request that act
 * opened for them (owner decision 7, 2026-12-01). It names each request by
 * its number and title and the audit by its title; never a description,
 * which is encrypted at rest and may carry what the auditor is looking for.
 */
export interface EvidenceRequestsOpenedPayload {
    recipientName: string;
    /** Empty when the person opening it has no name on record. */
    requesterName: string;
    auditTitle: string;
    auditId: string;
    tenantSlug: string;
    requests: Array<{ number: number; title: string; dueDate?: string | null }>;
    /**
     * The recipient is a Client (Infleqt Audit 3e): the link goes to the
     * client's own request list, the only page of the workspace it reaches.
     */
    toClient?: boolean;
}

export function buildEvidenceRequestsOpenedEmail(
    payload: EvidenceRequestsOpenedPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { recipientName, requesterName, auditTitle, auditId, tenantSlug, requests, toClient } = payload;
    const { t } = w;
    const count = requests.length;
    const link = appLink(toClient ? `/t/${tenantSlug}/client` : `/t/${tenantSlug}/audits?selected=${encodeURIComponent(auditId)}`);
    const viewText = toClient ? 'evidenceRequestsOpened.viewClientText' : 'evidenceRequestsOpened.viewText';
    const viewButton = toClient ? 'evidenceRequestsOpened.viewClientButton' : 'evidenceRequestsOpened.viewButton';
    const bodyKey = requesterName ? 'evidenceRequestsOpened.body' : 'evidenceRequestsOpened.bodyNoRequester';
    const line = (r: EvidenceRequestsOpenedPayload['requests'][number]) =>
        r.dueDate
            ? t('evidenceRequestsOpened.lineDue', { number: r.number, title: r.title, date: emailDate(w.locale, r.dueDate) })
            : t('evidenceRequestsOpened.line', { number: r.number, title: r.title });

    return {
        subject: t('evidenceRequestsOpened.subject', { count, audit: auditTitle }),
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            t(bodyKey, { requester: requesterName, audit: auditTitle }),
            '',
            ...requests.map((r) => `  ${line(r)}`),
            '',
            t(viewText, { link }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(t('evidenceRequestsOpened.heading', { count }))}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${htmlMessage(t, bodyKey, {
      requester: `<strong>${escapeHtml(requesterName)}</strong>`,
      audit: `<strong>${escapeHtml(auditTitle)}</strong>`,
  }, escapeHtml)}</p>
  <div style="background: #f4f6fa; border-left: 4px solid #4f46e5; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
    ${requests.map((r) => `<div style="padding: 2px 0;">${escapeHtml(line(r))}</div>`).join('\n    ')}
  </div>
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(t(viewButton))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Infleqt Audit 3e: emails to a client user ───
//
// Every one goes to a CLIENT (`/t/<slug>/client/**` is the only part of the
// workspace it reaches), names a request by its number, title and audit, and
// never carries a description, a response or a return reason: those are
// encrypted at rest and an outbox body is not.

/** A request as a client email names it. */
interface ClientEmailRequest {
    number: number;
    title: string;
    dueDate?: string | null;
}

function clientRequestLine(w: EmailWording, r: ClientEmailRequest): string {
    return r.dueDate
        ? w.t('evidenceRequestsOpened.lineDue', { number: r.number, title: r.title, date: emailDate(w.locale, r.dueDate) })
        : w.t('evidenceRequestsOpened.line', { number: r.number, title: r.title });
}

function clientEmailHtml(w: EmailWording, parts: {
    heading: string;
    recipientName: string;
    body: string;
    lines: string[];
    link: string;
    button: string;
    footer?: string;
}): string {
    const footer = parts.footer
        ? `\n  <p style="color: #999; font-size: 12px; margin-top: 16px;">${escapeHtml(parts.footer)}</p>`
        : '';
    return `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 16px;">${escapeHtml(parts.heading)}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(w.t('common.greeting', { name: parts.recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(parts.body)}</p>
  <div style="background: #f4f6fa; border-left: 4px solid #4f46e5; padding: 12px 16px; margin: 16px 0; border-radius: 4px;">
    ${parts.lines.map((l) => `<div style="padding: 2px 0;">${escapeHtml(l)}</div>`).join('\n    ')}
  </div>
  <a href="${escapeHtml(parts.link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500;">${escapeHtml(parts.button)}</a>${footer}
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(w.t('common.signOff'))}</p>
</div>`.trim();
}

export interface EvidenceRequestReturnedPayload {
    recipientName: string;
    auditTitle: string;
    tenantSlug: string;
    requestId: string;
    request: ClientEmailRequest;
}

/** A request was returned to a client user for more (decision 73). */
export function buildEvidenceRequestReturnedEmail(
    payload: EvidenceRequestReturnedPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { t } = w;
    const link = appLink(`/t/${payload.tenantSlug}/client/requests/${encodeURIComponent(payload.requestId)}`);
    const line = clientRequestLine(w, payload.request);
    const body = t('clientRequests.returned.body', { audit: payload.auditTitle });
    return {
        subject: t('clientRequests.returned.subject', { number: payload.request.number, audit: payload.auditTitle }),
        bodyText: [
            t('common.greeting', { name: payload.recipientName }),
            '',
            body,
            '',
            `  ${line}`,
            '',
            t('clientRequests.openRequestText', { link }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: clientEmailHtml(w, {
            heading: t('clientRequests.returned.heading'),
            recipientName: payload.recipientName,
            body,
            lines: [line],
            link,
            button: t('clientRequests.openRequestButton'),
        }),
    };
}

/** Which reminder a due email is: the daily scan's own windows. */
export type ClientDueWindow = 'week' | 'day' | 'today';

export interface EvidenceRequestDuePayload {
    recipientName: string;
    auditTitle: string;
    tenantSlug: string;
    requestId: string;
    window: ClientDueWindow;
    request: ClientEmailRequest;
}

/** A request asked of a client user is coming due (decision 73). */
export function buildEvidenceRequestDueEmail(
    payload: EvidenceRequestDuePayload,
    w: EmailWording,
): EmailTemplateResult {
    const { t } = w;
    const link = appLink(`/t/${payload.tenantSlug}/client/requests/${encodeURIComponent(payload.requestId)}`);
    const line = clientRequestLine(w, payload.request);
    const body = t(`clientRequests.due.body.${payload.window}`, { audit: payload.auditTitle });
    return {
        subject: t(`clientRequests.due.subject.${payload.window}`, { number: payload.request.number, audit: payload.auditTitle }),
        bodyText: [
            t('common.greeting', { name: payload.recipientName }),
            '',
            body,
            '',
            `  ${line}`,
            '',
            t('clientRequests.openRequestText', { link }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: clientEmailHtml(w, {
            heading: t(`clientRequests.due.heading.${payload.window}`),
            recipientName: payload.recipientName,
            body,
            lines: [line],
            link,
            button: t('clientRequests.openRequestButton'),
        }),
    };
}

export interface ClientRequestDigestPayload {
    recipientName: string;
    tenantSlug: string;
    /** Every outstanding request asked of the reader, overdue first. */
    requests: Array<ClientEmailRequest & {
        auditTitle: string;
        status: 'OPEN' | 'RETURNED';
        overdue: boolean;
    }>;
}

/**
 * Monday's summary of what a client user still has to answer (decisions 75 and
 * 76). The writer sends it only when `requests` is not empty: an empty summary
 * is no news, and zero is never reported as done.
 */
export function buildClientRequestDigestEmail(
    payload: ClientRequestDigestPayload,
    w: EmailWording,
): EmailTemplateResult {
    const { t } = w;
    const link = appLink(`/t/${payload.tenantSlug}/client`);
    const count = payload.requests.length;
    const overdue = payload.requests.filter((r) => r.overdue).length;
    const returned = payload.requests.filter((r) => r.status === 'RETURNED').length;
    const lines = payload.requests.map((r) => {
        const base = clientRequestLine(w, r);
        const tag = r.overdue
            ? t('clientRequests.digest.overdueTag')
            : r.status === 'RETURNED'
                ? t('clientRequests.digest.returnedTag')
                : '';
        return t('clientRequests.digest.line', { request: base, audit: r.auditTitle, tag });
    });
    const body = t('clientRequests.digest.body', { count, overdue, returned });
    const footer = t('clientRequests.digest.optOut');
    return {
        subject: t('clientRequests.digest.subject', { count }),
        bodyText: [
            t('common.greeting', { name: payload.recipientName }),
            '',
            body,
            '',
            ...lines.map((l) => `  ${l}`),
            '',
            t('clientRequests.openListText', { link }),
            '',
            footer,
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: clientEmailHtml(w, {
            heading: t('clientRequests.digest.heading', { count }),
            recipientName: payload.recipientName,
            body,
            lines,
            link,
            button: t('clientRequests.openListButton'),
            footer,
        }),
    };
}

// ─── Helpers ───

function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}
