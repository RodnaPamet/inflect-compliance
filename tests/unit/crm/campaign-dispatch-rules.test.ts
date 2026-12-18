/**
 * The pure rules of a campaign's dispatch (Inflect Business P09.2a2): the
 * order a frozen recipient is checked again in when dispatch claims them
 * (`src/lib/crm/campaign-delivery.ts`), the codes a delivery may end with,
 * which the database holds by CHECK `CrmCampaignDelivery_shape`, and what a
 * person may do with a sending campaign while the workspace is held or the
 * brake is off (`src/lib/crm/campaign-lifecycle.ts`). The dispatch itself is
 * proved against the database in `tests/integration/crm-campaign-dispatch.test.ts`.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
    CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES,
    CRM_CAMPAIGN_DELIVERY_SKIP_CODES,
    recheckDelivery,
    type CrmDeliveryRecheckFacts,
} from '@/lib/crm/campaign-delivery';
import { campaignActions, type CrmCampaignState } from '@/lib/crm/campaign-lifecycle';
import { CRM_EVERY_PURPOSE } from '@/lib/crm/consent';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 18, 9, minute));
const granted = { id: 'c-1', purposeKey: 'news', kind: 'GRANTED' as const, occurredAt: at(0) };
const eligible: CrmDeliveryRecheckFacts = {
    personVisibility: 'TEAM',
    personEmailHash: 'hash-a',
    frozenContactHash: 'hash-a',
    subscriptionStatus: 'ACTIVE',
    latestSuppressionKind: null,
    decidingConsent: granted,
};

describe('checking a frozen recipient again', () => {
    it('writes to a recipient whose facts still hold, and to one whose suppression was lifted', () => {
        expect(recheckDelivery(eligible, 'news')).toBeNull();
        expect(recheckDelivery({ ...eligible, latestSuppressionKind: 'LIFTED' }, 'news')).toBeNull();
    });

    it('names the first reason in the stated order, whatever else is also true', () => {
        const everything: CrmDeliveryRecheckFacts = {
            personVisibility: 'PRIVATE',
            personEmailHash: 'hash-b',
            frozenContactHash: 'hash-a',
            subscriptionStatus: 'UNSUBSCRIBED',
            latestSuppressionKind: 'SUPPRESSED',
            decidingConsent: null,
        };
        const seen: string[] = [];
        let facts = everything;
        const fixes: Array<Partial<CrmDeliveryRecheckFacts>> = [
            { personVisibility: 'TEAM' },
            { personEmailHash: 'hash-a' },
            { subscriptionStatus: 'ACTIVE' },
            { latestSuppressionKind: null },
            { decidingConsent: granted },
        ];
        for (const fix of fixes) {
            seen.push(recheckDelivery(facts, 'news') as string);
            facts = { ...facts, ...fix };
        }
        expect(seen).toEqual(['RESTRICTED', 'ADDRESS_CHANGED', 'UNSUBSCRIBED_FROM_LIST', 'SUPPRESSED', 'NO_CONSENT_RECORDED']);
        expect(recheckDelivery(facts, 'news')).toBeNull();
        expect(seen).toEqual(CRM_CAMPAIGN_DELIVERY_SKIP_CODES.slice(0, seen.length));
    });

    it('reads a person gone or with no address as restricted or changed, never as eligible', () => {
        expect(recheckDelivery({ ...eligible, personVisibility: null }, 'news')).toBe('RESTRICTED');
        expect(recheckDelivery({ ...eligible, personEmailHash: null }, 'news')).toBe('ADDRESS_CHANGED');
        expect(recheckDelivery({ ...eligible, subscriptionStatus: null }, 'news')).toBe('UNSUBSCRIBED_FROM_LIST');
    });

    it('takes a withdrawal for the purpose or for every purpose, and a grant for another purpose as no consent', () => {
        const withdrawn = { id: 'c-2', purposeKey: 'news', kind: 'WITHDRAWN' as const, occurredAt: at(5) };
        expect(recheckDelivery({ ...eligible, decidingConsent: withdrawn }, 'news')).toBe('WITHDRAWN_FOR_PURPOSE');
        expect(recheckDelivery({ ...eligible, decidingConsent: { ...withdrawn, purposeKey: CRM_EVERY_PURPOSE } }, 'news')).toBe(
            'WITHDRAWN_FROM_EVERY_PURPOSE',
        );
        expect(recheckDelivery({ ...eligible, decidingConsent: { ...granted, purposeKey: 'events' } }, 'news')).toBe('NO_CONSENT_RECORDED');
    });
});

describe('the codes a delivery ends with', () => {
    it('are exactly the codes the database admits for a skip and a refusal', () => {
        const dir = path.resolve(__dirname, '../../../prisma/migrations');
        const sql = fs
            .readdirSync(dir)
            .filter((d) => d.endsWith('_crm_campaign_dispatch'))
            .map((d) => fs.readFileSync(path.join(dir, d, 'migration.sql'), 'utf8'))
            .join('\n');
        const check = sql.slice(sql.indexOf('"CrmCampaignDelivery_shape"'), sql.indexOf('"CrmMarketingDispatchState_shape"'));
        const listAfter = (status: string) => {
            const arm = check.slice(check.indexOf(`"status" = '${status}'`));
            const list = arm.slice(arm.indexOf('IN (') + 4, arm.indexOf(')'));
            return [...list.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
        };
        expect(listAfter('SKIPPED')).toEqual([...CRM_CAMPAIGN_DELIVERY_SKIP_CODES]);
        expect(listAfter('REFUSED')).toEqual([...CRM_CAMPAIGN_DELIVERY_REFUSAL_CODES]);
    });
});

describe('a sending campaign', () => {
    const sending: CrmCampaignState = {
        status: 'SENDING',
        frozen: true,
        eligibleCount: 7,
        hasRevision: true,
        testSentLanguages: ['bg', 'en'],
        authorUserId: 'user-m',
        frozenByUserId: 'user-m',
        submittedByUserId: 'user-m',
    };
    const marketer = { userId: 'user-m', isMarketer: true, isApprover: false };
    const approver = { userId: 'user-a', isMarketer: false, isApprover: true };
    const reader = { userId: 'user-r', isMarketer: false, isApprover: false };
    const approved: CrmCampaignState = { ...sending, status: 'APPROVED' };
    const paused: CrmCampaignState = { ...sending, status: 'PAUSED' };

    it('is started, paused, resumed and cancelled by a marketer or an approver, and by no other reader', () => {
        for (const actor of [marketer, approver]) {
            expect(campaignActions(approved, actor)).toMatchObject({ start: true, pause: false, resume: false, cancel: true });
            expect(campaignActions(sending, actor)).toMatchObject({ start: false, pause: true, resume: false, cancel: true });
            expect(campaignActions(paused, actor)).toMatchObject({ start: false, pause: false, resume: true, cancel: true });
        }
        for (const state of [approved, sending, paused]) {
            expect(campaignActions(state, reader)).toMatchObject({ start: false, pause: false, resume: false, cancel: false });
        }
        expect(campaignActions(paused, { ...marketer, userId: null })).toMatchObject({ resume: false, pause: false, cancel: false });
    });

    it('neither starts nor resumes while the workspace is held or the brake is off, but still pauses and cancels', () => {
        for (const flags of [{ dispatchHeld: true }, { dispatchStopped: true }, { dispatchHeld: true, dispatchStopped: true }]) {
            expect(campaignActions({ ...approved, ...flags }, marketer)).toMatchObject({ start: false, cancel: true });
            expect(campaignActions({ ...sending, ...flags }, approver)).toMatchObject({ pause: true, cancel: true });
            expect(campaignActions({ ...paused, ...flags }, approver)).toMatchObject({ resume: false, cancel: true });
        }
    });
});
