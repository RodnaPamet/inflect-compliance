/**
 * #6038 — the email a requestee gets when evidence requests are opened for
 * them: one per person per act, listing each request by number and title,
 * naming the audit and the requester, in the workspace's language, and never
 * the request's description.
 */
jest.mock('@/env', () => ({ env: { APP_URL: 'https://app.example.test/' } }));

import { emailWording } from '@/app-layer/notifications/email-wording';
import { buildEvidenceRequestsOpenedEmail } from '@/app-layer/notifications/templates';

const payload = {
    recipientName: 'Ana',
    requesterName: 'Boris',
    auditTitle: 'Q4 access audit',
    auditId: 'aud-1',
    tenantSlug: 'acme',
    requests: [
        { number: 1, title: 'Leaver evidence', dueDate: '2026-12-15T00:00:00.000Z' },
        { number: 2, title: 'Joiner <evidence>' },
    ],
};

describe('the evidence-requests-opened email', () => {
    it('lists every request, names the audit and the requester, and links to the audit', async () => {
        const mail = buildEvidenceRequestsOpenedEmail(payload, await emailWording('en'));
        expect(mail.subject).toBe('2 evidence requests for Q4 access audit');
        expect(mail.bodyText).toContain('Boris has asked you for evidence for Q4 access audit:');
        expect(mail.bodyText).toContain('R-1 — Leaver evidence (due ');
        expect(mail.bodyText).toContain('R-2 — Joiner <evidence>');
        expect(mail.bodyText).toContain('https://app.example.test/t/acme/audits?selected=aud-1');
        // Text from a person is escaped in the HTML.
        expect(mail.bodyHtml).toContain('Joiner &lt;evidence&gt;');
        expect(mail.bodyHtml).not.toContain('<evidence>');
    });

    it('reads naturally for one request and for a requester with no name', async () => {
        const mail = buildEvidenceRequestsOpenedEmail(
            { ...payload, requesterName: '', requests: [payload.requests[0]] },
            await emailWording('en'),
        );
        expect(mail.subject).toBe('1 evidence request for Q4 access audit');
        expect(mail.bodyText).toContain('You have been asked for evidence for Q4 access audit:');
        expect(mail.bodyText).not.toContain(' has asked');
    });

    it('is written in Bulgarian for a Bulgarian workspace', async () => {
        const mail = buildEvidenceRequestsOpenedEmail(payload, await emailWording('bg'));
        expect(mail.subject).toBe('2 искания за доказателства за Q4 access audit');
        expect(mail.bodyText).toContain('Boris поиска от вас доказателства за Q4 access audit:');
    });
});
