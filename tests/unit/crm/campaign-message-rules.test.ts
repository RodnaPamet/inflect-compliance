/**
 * The pure rules of a campaign's preparation (Inflect Business P09.2a): the
 * message template a marketer writes (`src/lib/crm/campaign-template.ts`) and
 * the steps a campaign takes and who may take them
 * (`src/lib/crm/campaign-lifecycle.ts`). The pages and the server read the
 * same functions, so a page offers nothing the server would refuse.
 */
import { CrmCampaignDecisionKind, CrmCampaignStatus } from '@prisma/client';
import {
    CRM_CAMPAIGN_PREVIEW_UNSUBSCRIBE,
    campaignPageUrlOf,
    checkCampaignTexts,
    firstNameOf,
    renderCampaignMessage,
    sampleValuesFor,
    type CrmCampaignTexts,
} from '@/lib/crm/campaign-template';
import {
    CRM_CAMPAIGN_DECISION_KINDS,
    CRM_CAMPAIGN_STATUSES,
    CRM_CAMPAIGN_STEPS,
    campaignActions,
    campaignStepTo,
    campaignSubmitBlocker,
    isOwnCampaignWork,
    type CrmCampaignState,
} from '@/lib/crm/campaign-lifecycle';

const good: CrmCampaignTexts = {
    subjectBg: 'Здравейте, {{first_name|приятели}}',
    subjectEn: 'Hello, {{first_name|friends}}',
    bodyBg: 'Новини за {{account_name}}.\n\nОтписване: {{unsubscribe_link}}',
    bodyEn: 'News for {{account_name}}.\n\nUnsubscribe: {{unsubscribe_link}}',
};
const noLinks = { hasForm: false, hasReview: false };
const reasons = (texts: CrmCampaignTexts, links = noLinks) => checkCampaignTexts(texts, links).map((p) => `${p.part}:${p.reason}`);

describe('a campaign message', () => {
    it('passes with known fields, fallbacks on personal fields and the unsubscribe link in each body', () => {
        expect(checkCampaignTexts(good, noLinks)).toEqual([]);
    });

    it('needs every part, a one-line subject, paired braces and only the closed set of fields', () => {
        expect(reasons({ ...good, subjectEn: '  ' })).toEqual(['subjectEn:EMPTY']);
        expect(reasons({ ...good, subjectBg: 'Ред\nдруг' })).toEqual(['subjectBg:SUBJECT_LINE_BREAK']);
        expect(reasons({ ...good, bodyEn: 'Hi {{first_name} {{unsubscribe_link}}' })).toEqual(['bodyEn:UNBALANCED_BRACES']);
        expect(checkCampaignTexts({ ...good, subjectEn: 'Hi {{email}}' }, noLinks)).toEqual([
            { part: 'subjectEn', reason: 'MERGE_FIELD_UNKNOWN', field: 'email' },
        ]);
        expect(reasons({ ...good, subjectBg: 'x'.repeat(201) })).toEqual(['subjectBg:TOO_LONG']);
    });

    it('keeps links out of a subject, gives a link no fallback, and refuses a body without the unsubscribe link', () => {
        expect(reasons({ ...good, subjectEn: 'Leave {{unsubscribe_link}}' })).toEqual(['subjectEn:LINK_IN_SUBJECT']);
        expect(reasons({ ...good, bodyEn: 'Leave {{unsubscribe_link|here}}' })).toEqual(['bodyEn:LINK_FALLBACK']);
        expect(reasons({ ...good, bodyBg: 'Без връзка за отписване.' })).toEqual(['bodyBg:UNSUBSCRIBE_REQUIRED']);
    });

    it('links a form or a review page only when one is named, and refuses one named but never linked', () => {
        const withForm = { ...good, bodyEn: `${good.bodyEn}\nTell us: {{form_link}}` };
        expect(reasons(withForm)).toEqual(['bodyEn:FORM_LINK_WITHOUT_FORM']);
        expect(reasons(withForm, { hasForm: true, hasReview: false })).toEqual([]);
        expect(reasons(good, { hasForm: true, hasReview: true })).toEqual(['bodyBg:FORM_NOT_LINKED', 'bodyBg:REVIEW_NOT_LINKED']);
        const withReview = { ...good, bodyBg: `${good.bodyBg}\nОценка: {{review_link}}` };
        expect(reasons(withReview)).toEqual(['bodyBg:REVIEW_LINK_WITHOUT_PAGE']);
        expect(reasons(withReview, { hasForm: false, hasReview: true })).toEqual([]);
    });

    it('is written for the example person, a missing value taking the fallback, and a subject kept on one line', () => {
        const values = { ...sampleValuesFor('en', { formPageUrl: null, reviewPageUrl: null }), account_name: null, first_name: 'Ann\nB' };
        const message = renderCampaignMessage(good, 'en', values);
        expect(message.subject).toBe('Hello, Ann B');
        expect(message.body).toBe(`News for .\n\nUnsubscribe: ${CRM_CAMPAIGN_PREVIEW_UNSUBSCRIBE}`);
        const bg = renderCampaignMessage(good, 'bg', { ...sampleValuesFor('bg', { formPageUrl: null, reviewPageUrl: null }), first_name: null });
        expect(bg.subject).toBe('Здравейте, приятели');
        expect(bg.body).toContain('Пример ООД');
    });

    it('reads a first name and a page address strictly', () => {
        expect(firstNameOf('  Мария   Иванова ')).toBe('Мария');
        expect(firstNameOf('')).toBeNull();
        expect(campaignPageUrlOf('https://example.test/form?x=1')).toBe('https://example.test/form?x=1');
        for (const bad of ['http://example.test', 'https://u:p@example.test', 'https://exa mple.test', 'javascript:alert(1)', `https://e.test/${'a'.repeat(500)}`, 7]) {
            expect(campaignPageUrlOf(bad)).toBeNull();
        }
    });
});

const ready: CrmCampaignState = {
    status: 'READY',
    frozen: true,
    eligibleCount: 7,
    hasRevision: true,
    testSentLanguages: ['bg', 'en'],
    authorUserId: 'marketer',
    frozenByUserId: 'marketer',
    submittedByUserId: null,
};
const marketer = { userId: 'marketer', isMarketer: true, isApprover: true };
const approver = { userId: 'approver', isMarketer: false, isApprover: true };

describe('a campaign’s steps', () => {
    it('are the database’s statuses and decision kinds, and every step leads to a status', () => {
        expect([...CRM_CAMPAIGN_STATUSES].sort()).toEqual(Object.values(CrmCampaignStatus).sort());
        expect([...CRM_CAMPAIGN_DECISION_KINDS].sort()).toEqual(Object.values(CrmCampaignDecisionKind).sort());
        for (const step of Object.values(CRM_CAMPAIGN_STEPS)) expect(CRM_CAMPAIGN_STATUSES).toContain(step.to);
    });

    it('move one way: freeze once, approve only what is pending, and nothing out of an archive', () => {
        expect(campaignStepTo('FREEZE', 'DRAFT')).toBe('READY');
        expect(campaignStepTo('FREEZE', 'READY')).toBeNull();
        expect(campaignStepTo('APPROVE', 'READY')).toBeNull();
        expect(campaignStepTo('APPROVE', 'PENDING_APPROVAL')).toBe('APPROVED');
        expect(campaignStepTo('REVISE', 'APPROVED')).toBe('READY');
        expect(campaignStepTo('CANCEL', 'DRAFT')).toBeNull();
        for (const kind of CRM_CAMPAIGN_DECISION_KINDS) expect(campaignStepTo(kind, 'ARCHIVED')).toBeNull();
    });

    it('submit only a ready campaign with a message, somebody to write to and a test in both languages', () => {
        expect(campaignSubmitBlocker(ready)).toBeNull();
        expect(campaignSubmitBlocker({ ...ready, status: 'DRAFT' })).toBe('NOT_READY');
        expect(campaignSubmitBlocker({ ...ready, hasRevision: false })).toBe('NO_MESSAGE');
        expect(campaignSubmitBlocker({ ...ready, eligibleCount: 0 })).toBe('AUDIENCE_EMPTY');
        expect(campaignSubmitBlocker({ ...ready, testSentLanguages: ['bg'] })).toBe('TEST_SEND_REQUIRED');
    });

    it('never let whoever wrote, froze or submitted a campaign approve or return it, even holding both keys', () => {
        const pending = { ...ready, status: 'PENDING_APPROVAL' as const, submittedByUserId: 'marketer' };
        expect(campaignActions(pending, marketer)).toMatchObject({ approve: false, return: false, withdraw: true, cancel: true });
        expect(campaignActions(pending, approver)).toMatchObject({ approve: true, return: true, withdraw: false, cancel: true, revise: false });
        expect(isOwnCampaignWork({ authorUserId: 'a', frozenByUserId: 'b', submittedByUserId: 'c' }, 'b')).toBe(true);
        expect(isOwnCampaignWork({ authorUserId: 'a', frozenByUserId: 'b', submittedByUserId: 'c' }, null)).toBe(true);
        expect(isOwnCampaignWork({ authorUserId: 'a', frozenByUserId: 'b', submittedByUserId: 'c' }, 'd')).toBe(false);
    });

    it('offer a marketer the message and the segment only before sending, and the audience freeze once', () => {
        const draft = { ...ready, status: 'DRAFT' as const, frozen: false, eligibleCount: null, testSentLanguages: [] };
        expect(campaignActions(draft, marketer)).toMatchObject({ revise: true, editSegment: true, freeze: true, submit: false, archive: true });
        expect(campaignActions(ready, marketer)).toMatchObject({ revise: true, editSegment: false, freeze: false, submit: true });
        expect(campaignActions({ ...ready, status: 'SENDING' }, marketer)).toMatchObject({ revise: false, testSend: false, cancel: true, archive: false });
        expect(campaignActions(ready, { userId: null, isMarketer: true, isApprover: true })).toMatchObject({ revise: false, submit: false, cancel: false });
    });
});
