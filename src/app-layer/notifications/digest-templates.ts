/**
 * Digest Email Templates — Grouped Notification Templates
 *
 * Templates for owner-grouped digest notifications sent from
 * periodic monitoring jobs. Each template renders multiple
 * DueItems for a single recipient into one consolidated email.
 *
 * Digest types:
 *   - DEADLINE_DIGEST  — controls, policies, tasks, risks, test plans
 *   - EVIDENCE_EXPIRY_DIGEST — evidence expiring/expired
 *   - VENDOR_RENEWAL_DIGEST — vendor reviews/renewals
 *
 * @module app-layer/notifications/digest-templates
 */

import type { DueItem, DueItemUrgency, MonitoredEntityType } from '../jobs/types';
import { DEFAULT_LOCALE } from '@/lib/locale-constants';
import { appLink } from './app-link';
import { catalogueText, htmlMessage, type EmailWording } from './email-wording';

export interface EmailTemplateResult {
    subject: string;
    bodyText: string;
    bodyHtml: string;
}

// ─── Shared Helpers ─────────────────────────────────────────────────

function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

const URGENCY_EMOJI: Record<DueItemUrgency, string> = {
    OVERDUE: '🔴',
    URGENT: '🟡',
    UPCOMING: '🟢',
};

const URGENCY_COLOR: Record<DueItemUrgency, string> = {
    OVERDUE: '#ef4444',
    URGENT: '#f59e0b',
    UPCOMING: '#10b981',
};

const ENTITY_PATH: Record<MonitoredEntityType, string> = {
    CONTROL: 'controls',
    EVIDENCE: 'evidence',
    POLICY: 'policies',
    VENDOR: 'vendors',
    TASK: 'tasks',
    RISK: 'risks',
    TEST_PLAN: 'controls', // test plans live under controls
    // Both treatment-plan + milestone deep-link to the parent risk's
    // detail page where the treatment-plan card surfaces them.
    TREATMENT_PLAN: 'risks',
    TREATMENT_MILESTONE: 'risks',
    AUDIT_CYCLE: 'audits/cycles',
    // Findings have no detail route; the list page is the honest destination
    // (the calendar loader makes the same call for the same reason).
    FINDING: 'findings',
    // Each request has its own page; the list is filtered by audit there.
    AUDIT_EVIDENCE_REQUEST: 'audits/requests',
};

// ─── Text Rendering Helpers ─────────────────────────────────────────

/**
 * Why an item is listed. English keeps the sentence the monitor wrote
 * ("Policy review overdue by 3 day(s)"); the type column already names the
 * kind of item, so another language says only how late or how soon, from the
 * same structured fields, in its own words.
 */
function reasonOf(w: EmailWording, item: DueItem): string {
    if (w.locale === DEFAULT_LOCALE) return item.reason;
    const days = Math.abs(item.daysRemaining);
    const overdue = item.urgency === 'OVERDUE';
    if (item.entityType === 'EVIDENCE') return w.t(overdue ? 'digest.reason.expired' : 'digest.reason.expires', { days });
    return w.t(overdue ? 'digest.reason.overdue' : 'digest.reason.due', { days });
}

function renderItemText(w: EmailWording, item: DueItem): string {
    const emoji = URGENCY_EMOJI[item.urgency];
    return `  ${emoji} ${catalogueText(w, item.name)} — ${reasonOf(w, item)}`;
}

function renderItemHtml(w: EmailWording, item: DueItem, tenantSlug: string): string {
    const color = URGENCY_COLOR[item.urgency];
    const label = w.t(`digest.urgency.${item.urgency}`);
    const path = ENTITY_PATH[item.entityType];
    const entityLabel = w.t(`digest.entity.${item.entityType}`);

    return `
<tr>
  <td style="padding: 8px 12px; border-bottom: 1px solid #eee;">
    <span style="display: inline-block; background: ${color}; color: #fff; font-size: 11px; padding: 2px 8px; border-radius: 10px; font-weight: 600;">${escapeHtml(label)}</span>
  </td>
  <td style="padding: 8px 12px; border-bottom: 1px solid #eee; color: #666; font-size: 13px;">${escapeHtml(entityLabel)}</td>
  <td style="padding: 8px 12px; border-bottom: 1px solid #eee;">
    <a href="${escapeHtml(appLink(`/t/${tenantSlug}/${path}`))}" style="color: #4f46e5; text-decoration: none; font-weight: 500;">${escapeHtml(catalogueText(w, item.name))}</a>
  </td>
  <td style="padding: 8px 12px; border-bottom: 1px solid #eee; color: #666; font-size: 13px;">${escapeHtml(reasonOf(w, item))}</td>
</tr>`.trim();
}

// ─── Digest Table Builder ───────────────────────────────────────────

function buildDigestTable(w: EmailWording, items: DueItem[], tenantSlug: string): string {
    const rows = items.map(i => renderItemHtml(w, i, tenantSlug)).join('\n');
    const th = (key: string) =>
        `<th style="text-align: left; padding: 8px 12px; border-bottom: 2px solid #e2e8f0; font-size: 12px; color: #64748b; text-transform: uppercase;">${escapeHtml(w.t(`digest.column.${key}`))}</th>`;
    return `
<table style="width: 100%; border-collapse: collapse; margin: 16px 0;">
  <thead>
    <tr style="background: #f8fafc;">
      ${th('status')}
      ${th('type')}
      ${th('name')}
      ${th('details')}
    </tr>
  </thead>
  <tbody>
    ${rows}
  </tbody>
</table>`.trim();
}

function summaryLine(w: EmailWording, items: DueItem[]): string {
    const overdue = items.filter(i => i.urgency === 'OVERDUE').length;
    const urgent = items.filter(i => i.urgency === 'URGENT').length;
    const upcoming = items.filter(i => i.urgency === 'UPCOMING').length;
    const parts: string[] = [];
    if (overdue > 0) parts.push(`${URGENCY_EMOJI.OVERDUE} ${w.t('digest.summary.overdue', { count: overdue })}`);
    if (urgent > 0) parts.push(`${URGENCY_EMOJI.URGENT} ${w.t('digest.summary.urgent', { count: urgent })}`);
    if (upcoming > 0) parts.push(`${URGENCY_EMOJI.UPCOMING} ${w.t('digest.summary.upcoming', { count: upcoming })}`);
    return parts.join(', ');
}

// ─── Audience ───────────────────────────────────────────────────────

/**
 * WHY the reader was chosen, which is not the same as what is in the digest.
 *
 * `OWNER` — every item is assigned to this person. `TENANT_ADMIN` — the items
 * have NO owner, and the reader is receiving them because somebody has to see
 * work nobody has picked up (`digest-dispatcher`'s unowned fallback).
 *
 * Both audiences used to get the same sentence: "You have N item(s) that need
 * your attention". For an owner that is accurate. For an admin on the fallback
 * it describes work they were never assigned — and in production the fallback
 * is not the exception but the rule: 123 of 125 controls, 9 of 18 policies and
 * 4 of 4 risks have no owner, so almost every item an admin sees arrives
 * mislabelled as theirs. The report that opened #3165 was exactly that:
 * "people receive notifications of overdue policies when they are not assigned
 * on them".
 *
 * This is a copy change rather than a filter on purpose. Unowned overdue work
 * is a governance gap, and the digest is where it becomes visible — suppressing
 * it would be how an unowned overdue control stays overdue. What changes is
 * that the email now says which of the two things it is.
 */
export type DigestAudience = 'OWNER' | 'TENANT_ADMIN';

interface Lede {
    subject: string;
    heading: string;
    text: string;
    html: string;
}

interface LedeInput {
    w: EmailWording;
    audience: DigestAudience;
    /** The items, counted and named: "3 item(s)", „3 елемента“. */
    items: string;
    /** How many, for the sentence's own plural forms. */
    count: number;
    urgencyMarker: string;
    /** The per-category copy for the OWNER path. */
    owner: { subject: string; heading: string; text: string; html: string };
}

/**
 * The subject, heading and opening line for an audience.
 *
 * OWNER returns the caller's copy untouched, so a reader's filters and
 * mail threading do not move. TENANT_ADMIN leads with the absence of an owner,
 * because that is the actionable fact — the fix is to assign one, and that is
 * also what removes the item from this digest.
 */
function buildLede({ w, audience, items, count, urgencyMarker, owner }: LedeInput): Lede {
    if (audience === 'TENANT_ADMIN') {
        const why = w.t('digest.adminWhy');
        return {
            subject: w.t('digest.adminSubject', { urgency: urgencyMarker, items, count }),
            heading: escapeHtml(w.t('digest.adminHeading')),
            text: w.t('digest.adminLead', { items, why, count }),
            html: htmlMessage(w.t, 'digest.adminLead', { items: `<strong>${escapeHtml(items)}</strong>` }, escapeHtml, { why, count }),
        };
    }
    return {
        subject: `${urgencyMarker}${owner.subject}`,
        heading: `${urgencyMarker}${escapeHtml(owner.heading)}`,
        text: owner.text,
        html: owner.html,
    };
}

// ─── Deadline Digest ────────────────────────────────────────────────

export interface DeadlineDigestPayload {
    recipientName: string;
    tenantSlug: string;
    items: DueItem[];
    /** Why this reader was chosen — decides whether the copy claims the items are theirs. */
    audience: DigestAudience;
}

export function buildDeadlineDigestEmail(payload: DeadlineDigestPayload, w: EmailWording): EmailTemplateResult {
    const { recipientName, tenantSlug, items, audience } = payload;
    const { t } = w;
    const summary = summaryLine(w, items);
    const overdue = items.filter(i => i.urgency === 'OVERDUE').length;
    const urgencyMarker = overdue > 0 ? '🔴 ' : '';
    const counted = t('digest.deadlineItems', { count: items.length });
    const lede = buildLede({
        w,
        audience,
        items: counted,
        count: items.length,
        urgencyMarker,
        owner: {
            subject: t('digest.deadlineSubject', { items: counted, count: items.length }),
            heading: t('digest.deadlineHeading'),
            text: t('digest.deadlineText', { items: counted, count: items.length }),
            html: htmlMessage(t, 'digest.deadlineHtml', { items: `<strong>${escapeHtml(counted)}</strong>` }, escapeHtml, { count: items.length }),
        },
    });
    const link = appLink(`/t/${tenantSlug}/dashboard`);

    return {
        subject: lede.subject,
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            lede.text,
            summary,
            '',
            ...items.map((i) => renderItemText(w, i)),
            '',
            t('digest.deadlineViewText', { link }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 640px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 8px;">${lede.heading}</h2>
  <p style="color: #666; font-size: 14px; margin-bottom: 16px;">${escapeHtml(summary)}</p>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${lede.html}</p>
  ${buildDigestTable(w, items, tenantSlug)}
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500; margin-top: 8px;">${escapeHtml(t('digest.deadlineViewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Evidence Expiry Digest ─────────────────────────────────────────

export interface EvidenceExpiryDigestPayload {
    recipientName: string;
    tenantSlug: string;
    items: DueItem[];
    /** Why this reader was chosen — decides whether the copy claims the items are theirs. */
    audience: DigestAudience;
}

export function buildEvidenceExpiryDigestEmail(payload: EvidenceExpiryDigestPayload, w: EmailWording): EmailTemplateResult {
    const { recipientName, tenantSlug, items, audience } = payload;
    const { t } = w;
    const expired = items.filter(i => i.urgency === 'OVERDUE').length;
    const urgencyMarker = expired > 0 ? '⚠️ ' : '';
    const counted = t('digest.evidenceItems', { count: items.length });
    const lede = buildLede({
        w,
        audience,
        items: counted,
        count: items.length,
        urgencyMarker,
        owner: {
            subject: t('digest.evidenceSubject', { count: items.length }),
            heading: t('digest.evidenceHeading'),
            text: t('digest.evidenceLead', { items: counted, count: items.length }),
            html: htmlMessage(t, 'digest.evidenceLead', { items: `<strong>${escapeHtml(counted)}</strong>` }, escapeHtml, { count: items.length }),
        },
    });
    const link = appLink(`/t/${tenantSlug}/evidence`);

    return {
        subject: lede.subject,
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            lede.text,
            '',
            ...items.map((i) => renderItemText(w, i)),
            '',
            t('digest.evidenceAction'),
            '',
            t('digest.evidenceViewText', { link }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 640px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 8px;">${lede.heading}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${lede.html}</p>
  ${buildDigestTable(w, items, tenantSlug)}
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('digest.evidenceAction'))}</p>
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500; margin-top: 8px;">${escapeHtml(t('digest.evidenceViewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

// ─── Vendor Renewal Digest ──────────────────────────────────────────

export interface VendorRenewalDigestPayload {
    recipientName: string;
    tenantSlug: string;
    items: DueItem[];
    /** Why this reader was chosen — decides whether the copy claims the items are theirs. */
    audience: DigestAudience;
}

export function buildVendorRenewalDigestEmail(payload: VendorRenewalDigestPayload, w: EmailWording): EmailTemplateResult {
    const { recipientName, tenantSlug, items, audience } = payload;
    const { t } = w;
    const overdue = items.filter(i => i.urgency === 'OVERDUE').length;
    const urgencyMarker = overdue > 0 ? '🔴 ' : '';
    const counted = t('digest.vendorItems', { count: items.length });
    const lede = buildLede({
        w,
        audience,
        items: counted,
        count: items.length,
        urgencyMarker,
        owner: {
            subject: t('digest.vendorSubject', { items: counted, count: items.length }),
            heading: t('digest.vendorHeading'),
            text: t('digest.vendorLead', { items: counted, count: items.length }),
            html: htmlMessage(t, 'digest.vendorLead', { items: `<strong>${escapeHtml(counted)}</strong>` }, escapeHtml, { count: items.length }),
        },
    });
    const link = appLink(`/t/${tenantSlug}/vendors`);

    return {
        subject: lede.subject,
        bodyText: [
            t('common.greeting', { name: recipientName }),
            '',
            lede.text,
            '',
            ...items.map((i) => renderItemText(w, i)),
            '',
            t('digest.vendorViewText', { link }),
            '',
            t('common.signOff'),
        ].join('\n'),
        bodyHtml: `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 640px; margin: 0 auto; padding: 24px;">
  <h2 style="color: #1a1a2e; font-size: 18px; margin-bottom: 8px;">${lede.heading}</h2>
  <p style="color: #444; line-height: 1.5;">${escapeHtml(t('common.greeting', { name: recipientName }))}</p>
  <p style="color: #444; line-height: 1.5;">${lede.html}</p>
  ${buildDigestTable(w, items, tenantSlug)}
  <a href="${escapeHtml(link)}" style="display: inline-block; background: #4f46e5; color: #fff; padding: 10px 20px; border-radius: 6px; text-decoration: none; font-weight: 500; margin-top: 8px;">${escapeHtml(t('digest.vendorViewButton'))}</a>
  <p style="color: #999; font-size: 12px; margin-top: 24px;">${escapeHtml(t('common.signOff'))}</p>
</div>`.trim(),
    };
}

