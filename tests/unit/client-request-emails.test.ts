/**
 * Infleqt Audit 3e (#6240, owner decisions 73-76) — the emails a client user
 * gets beside the opening one: a request returned for more, a request coming
 * due, and Monday's summary. Each links into the client namespace, the only
 * part of the workspace a Client reaches, is written in the workspace's
 * language, and names a request by number and title only. The opening email
 * sends a Client to its own request list.
 */
jest.mock('@/env', () => ({ env: { APP_URL: 'https://app.example.test/' } }));

import { emailWording } from '@/app-layer/notifications/email-wording';
import {
    buildClientRequestDigestEmail,
    buildEvidenceRequestDueEmail,
    buildEvidenceRequestReturnedEmail,
    buildEvidenceRequestsOpenedEmail,
    type ClientDueWindow,
} from '@/app-layer/notifications/templates';

const request = { number: 4, title: 'Leaver <list>', dueDate: '2026-12-21T00:00:00.000Z' };
const base = { recipientName: 'Ana', auditTitle: 'FY2026 audit', tenantSlug: 'acme-client', requestId: 'req-4' };
const REQUEST_LINK = 'https://app.example.test/t/acme-client/client/requests/req-4';

describe('the returned email', () => {
    it("names the request and the audit, links to the client's own request page, and escapes text", async () => {
        const mail = buildEvidenceRequestReturnedEmail({ ...base, request }, await emailWording('en'));
        expect(mail.subject).toBe('R-4 returned for more — FY2026 audit');
        expect(mail.bodyText).toContain('R-4 — Leaver <list> (due ');
        expect(mail.bodyText).toContain(REQUEST_LINK);
        expect(mail.bodyText).not.toContain('/audits');
        expect(mail.bodyHtml).toContain('Leaver &lt;list&gt;');
        expect(mail.bodyHtml).not.toContain('<list>');
    });

    it('is written in Bulgarian for a Bulgarian workspace', async () => {
        const mail = buildEvidenceRequestReturnedEmail({ ...base, request }, await emailWording('bg'));
        expect(mail.subject).toBe('R-4 е върната за допълване — FY2026 audit');
        expect(mail.bodyText).toContain('Вашият одитор върна тази заявка по FY2026 audit');
    });
});

describe('the due email', () => {
    it.each<[ClientDueWindow, string, string]>([
        ['week', 'R-4 is due in one week — FY2026 audit', 'Срокът на R-4 е след една седмица — FY2026 audit'],
        ['day', 'R-4 is due tomorrow — FY2026 audit', 'Срокът на R-4 е утре — FY2026 audit'],
        ['today', 'R-4 is due today — FY2026 audit', 'Срокът на R-4 е днес — FY2026 audit'],
    ])('names the %s window in both languages and links to the request', async (window, en, bg) => {
        const english = buildEvidenceRequestDueEmail({ ...base, window, request }, await emailWording('en'));
        expect(english.subject).toBe(en);
        expect(english.bodyText).toContain(REQUEST_LINK);
        const bulgarian = buildEvidenceRequestDueEmail({ ...base, window, request }, await emailWording('bg'));
        expect(bulgarian.subject).toBe(bg);
    });
});

describe("Monday's summary", () => {
    const requests = [
        { number: 1, title: 'Bank letters', auditTitle: 'FY2026 audit', status: 'OPEN' as const, overdue: true, dueDate: '2026-12-01T00:00:00.000Z' },
        { number: 2, title: 'Stock count', auditTitle: 'FY2026 audit', status: 'RETURNED' as const, overdue: false, dueDate: null },
        { number: 3, title: 'Payroll', auditTitle: 'FY2026 audit', status: 'OPEN' as const, overdue: false },
    ];

    it('counts what waits, marks the overdue and returned, links to the request list, and says how to stop it', async () => {
        const mail = buildClientRequestDigestEmail({ recipientName: 'Ana', tenantSlug: 'acme-client', requests }, await emailWording('en'));
        expect(mail.subject).toBe('3 requests waiting for you');
        expect(mail.bodyText).toContain('3 requests are waiting for you: 1 overdue, 1 returned for more.');
        expect(mail.bodyText).toContain('R-1 — Bank letters (due ');
        expect(mail.bodyText).toContain(' · FY2026 audit — overdue');
        expect(mail.bodyText).toContain('R-2 — Stock count · FY2026 audit — returned for more');
        expect(mail.bodyText).toContain('R-3 — Payroll · FY2026 audit\n');
        expect(mail.bodyText).toContain('https://app.example.test/t/acme-client/client');
        expect(mail.bodyText).toContain('switch it off');
    });

    it('reads naturally for one request, and in Bulgarian', async () => {
        const one = buildClientRequestDigestEmail(
            { recipientName: 'Ana', tenantSlug: 'acme-client', requests: [requests[2]] },
            await emailWording('en'),
        );
        expect(one.subject).toBe('1 request waiting for you');
        const bulgarian = buildClientRequestDigestEmail({ recipientName: 'Ана', tenantSlug: 'acme-client', requests }, await emailWording('bg'));
        expect(bulgarian.subject).toBe('3 заявки ви очакват');
        expect(bulgarian.bodyText).toContain('3 заявки ви очакват. Просрочени: 1, върнати за допълване: 1.');
        expect(bulgarian.bodyText).toContain(' — просрочена');
    });
});

describe('the opening email, to a Client', () => {
    const payload = {
        recipientName: 'Ana',
        requesterName: 'Boris',
        auditTitle: 'FY2026 audit',
        auditId: 'aud-1',
        tenantSlug: 'acme-client',
        requests: [request],
    };

    it('sends a Client to its own request list, and anybody else to the audit', async () => {
        const toClient = buildEvidenceRequestsOpenedEmail({ ...payload, toClient: true }, await emailWording('en'));
        expect(toClient.bodyText).toContain('See your requests: https://app.example.test/t/acme-client/client');
        expect(toClient.bodyText).not.toContain('/audits');
        const toFirm = buildEvidenceRequestsOpenedEmail(payload, await emailWording('en'));
        expect(toFirm.bodyText).toContain('https://app.example.test/t/acme-client/audits?selected=aud-1');
        const bulgarian = buildEvidenceRequestsOpenedEmail({ ...payload, toClient: true }, await emailWording('bg'));
        expect(bulgarian.bodyText).toContain('Вижте заявките си: ');
    });
});
