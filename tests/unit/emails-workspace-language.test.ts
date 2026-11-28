/**
 * EVERY EMAIL IS WRITTEN IN THE WORKSPACE'S DEFAULT LANGUAGE (#5996, owner
 * decision 2026-11-28), as the task-assigned email has been since 2026-11-25.
 *
 *   1. `enqueueEmail` reads the workspace's language once and renders the
 *      outbox row in it, for every type, not only TASK_ASSIGNED.
 *   2. Catalogue text the email quotes (a control's name) is in that
 *      language; text a person wrote goes out as written.
 *   3. Counts take the language's plural forms („1 ден“, „7 дни“).
 *   4. The due-item digests and the leaver emails follow the same wording.
 */
jest.mock('@/env', () => ({ env: { APP_URL: 'https://app.example.test/' } }));
jest.mock('@/app-layer/notifications/settings', () => ({
    ...jest.requireActual('@/app-layer/notifications/settings'),
    isNotificationsEnabled: jest.fn().mockResolvedValue(true),
}));

import { withSkipDuplicates } from '../helpers/outbox-double';
import { enqueueEmail } from '@/app-layer/notifications/enqueue';
import { emailWording } from '@/app-layer/notifications/email-wording';
import { buildDeadlineDigestEmail } from '@/app-layer/notifications/digest-templates';
import { buildIdentityLeaverNeedsActionEmail } from '@/app-layer/notifications/leaver-templates';
import { buildAccessReviewReminderEmail } from '@/app-layer/notifications/templates';
import type { DueItem } from '@/app-layer/jobs/types';
import { _renderDigestEmail, type DigestData } from '@/app-layer/jobs/compliance-digest';

function workspace(defaultLocale: string) {
    const create = jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'out-1', ...data }));
    const findUnique = jest.fn(async () => ({ defaultLocale }));
    const db = { notificationOutbox: withSkipDuplicates(create), tenant: { findUnique } } as never;
    return { db, create, findUnique };
}

const EXCEPTION = {
    recipientName: 'Алиса',
    controlName: 'Access to source code',
    controlCode: 'A.8.4',
    daysRemaining: 7 as const,
    expiresAtIso: '2026-12-01T10:00:00Z',
    tenantSlug: 'acme',
    exceptionId: 'exc-1',
    controlId: 'ctl-1',
};

async function sentException(defaultLocale: string, controlName = EXCEPTION.controlName) {
    const w = workspace(defaultLocale);
    await enqueueEmail(w.db, {
        tenantId: 'tenant-1',
        type: 'EXCEPTION_EXPIRING',
        toEmail: 'alisa@example.com',
        entityId: 'exc-1',
        payload: { ...EXCEPTION, controlName },
    });
    return { row: w.create.mock.calls[0][0].data as { subject: string; bodyText: string; bodyHtml: string }, findUnique: w.findUnique };
}

describe('every email follows the workspace language', () => {
    it('a Bulgarian workspace gets an exception reminder in Bulgarian, catalogue name included', async () => {
        const { row, findUnique } = await sentException('bg');
        expect(findUnique).toHaveBeenCalledTimes(1);
        expect(row.subject).toBe('⏰ Изключение от контрол изтича след 7 дни: A.8.4 — Достъп до изходен код');
        expect(row.bodyText).toContain('Здравейте, Алиса,');
        expect(row.bodyText).toContain('  Контрол: A.8.4 — Достъп до изходен код');
        expect(row.bodyText).toContain('1 декември 2026 г.');
        expect(row.bodyHtml).toContain('Отворете изключението');
        expect(row.bodyText).not.toMatch(/Control exception|Hi |Open the exception/);
    });

    it('a control a person renamed keeps the name they gave it', async () => {
        const { row } = await sentException('bg', 'Source code access (our repos)');
        expect(row.subject).toContain('A.8.4 — Source code access (our repos)');
    });

    it('an English workspace gets the email as before', async () => {
        const { row } = await sentException('en');
        expect(row.subject).toBe('⏰ Control exception expires in 7 days: A.8.4 — Access to source code');
        expect(row.bodyText).toContain('  Expires: Tue, 01 Dec 2026 10:00:00 GMT (7 days)');
    });

    it('counts take the plural form of the language', async () => {
        const bg = await emailWording('bg');
        const one = buildAccessReviewReminderEmail(
            { reviewerName: 'А', campaignName: 'Q4', daysUntilDue: -1, pendingDecisions: 1, totalDecisions: 2, tenantSlug: 'acme', accessReviewId: 'ar' },
            bg,
        );
        const many = buildAccessReviewReminderEmail(
            { reviewerName: 'А', campaignName: 'Q4', daysUntilDue: -5, pendingDecisions: 1, totalDecisions: 2, tenantSlug: 'acme', accessReviewId: 'ar' },
            bg,
        );
        expect(one.subject).toContain('просрочена с 1 ден');
        expect(many.subject).toContain('просрочена с 5 дни');
        const en = await emailWording('en');
        const enOne = buildAccessReviewReminderEmail(
            { reviewerName: 'A', campaignName: 'Q4', daysUntilDue: -1, pendingDecisions: 1, totalDecisions: 2, tenantSlug: 'acme', accessReviewId: 'ar' },
            en,
        );
        expect(enOne.subject).toBe('⏰ Access review overdue by 1 day: Q4');
    });

    it('a digest lists catalogue items in the language, with the lateness in its own words', async () => {
        const item: DueItem = {
            entityType: 'CONTROL',
            entityId: 'c1',
            tenantId: 't',
            name: 'Access to source code',
            reason: 'Control testing overdue by 3 day(s)',
            urgency: 'OVERDUE',
            dueDate: '2026-11-25',
            daysRemaining: -3,
        };
        const bg = buildDeadlineDigestEmail({ recipientName: 'А', tenantSlug: 'acme', items: [item], audience: 'TENANT_ADMIN' }, await emailWording('bg'));
        expect(bg.subject).toBe('🔴 Без отговорник: 1 елемент');
        // The verb agrees with the count, singular here.
        expect(bg.bodyText).toContain('1 елемент в това работно пространство няма определен отговорник.');
        expect(bg.bodyText).toContain('🔴 Достъп до изходен код — Просрочено с 3 дни');
        expect(bg.bodyHtml).toContain('Контрол');
        const en = buildDeadlineDigestEmail({ recipientName: 'A', tenantSlug: 'acme', items: [item], audience: 'OWNER' }, await emailWording('en'));
        expect(en.bodyText).toContain('🔴 Access to source code — Control testing overdue by 3 day(s)');
    });

    it('a leaver email is in the language and names no account identifier', async () => {
        const mail = buildIdentityLeaverNeedsActionEmail(
            {
                recipientName: 'Алиса',
                audience: 'IT',
                workerName: 'Дан',
                provider: 'entra-id',
                occurredAt: '2026-11-28T05:00:00Z',
                tenantSlug: 'acme',
                outcome: 'FAILED',
                detail: 'consent missing',
                journalRef: 'jr-1',
            },
            await emailWording('bg'),
        );
        expect(mail.subject).toBe('Необходимо е действие: акаунтът на Дан в entra-id все още е активен');
        expect(mail.bodyText).toContain('Референция в дневника: jr-1');
        expect(mail.bodyText).toContain('Причина: consent missing');
    });

    it('the weekly compliance digest is in the language, counts and all', async () => {
        const data: DigestData = {
            tenantName: 'Acme', snapshotDate: '2026-11-28', controlCoveragePercent: 75.3,
            controlsImplemented: 75, controlsApplicable: 100, risksTotal: 10, risksOpen: 6,
            risksCritical: 1, risksHigh: 3, evidenceOverdue: 4, evidenceDueSoon7d: 1,
            policiesOverdueReview: 2, tasksOpen: 9, tasksOverdue: 1, findingsOpen: 3,
            coverageDelta: null, risksOpenDelta: -1, evidenceOverdueDelta: 0, findingsOpenDelta: 2,
        };
        const bg = _renderDigestEmail(data, 7, await emailWording('bg'));
        expect(bg.subject).toBe('[Acme] Седмично обобщение за съответствието — 2026-11-28');
        expect(bg.text).toContain('  Промяна за 7 дни: няма данни');
        expect(bg.text).toContain('  1 критичен риск');
        expect(bg.text).toContain('  2 политики се нуждаят от преглед');
        expect(bg.html).toContain('<html lang="bg">');
        const en = _renderDigestEmail(data, 7, await emailWording('en'));
        expect(en.subject).toBe('[Acme] Weekly Compliance Digest — 2026-11-28');
        expect(en.html).toContain('1 critical risk<');
    });
});
