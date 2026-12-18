/**
 * A CRM campaign's steps (Inflect Business P09.2): which decision moves a
 * campaign from which status to which, the codes a return, a pause and a
 * cancellation carry, and what a person may do next. Pure and browser-safe:
 * the usecases ask it, the pages show what it allows, and the database holds
 * the same steps (trigger `crm_campaign_decision_guard`), which is the rule
 * this module mirrors and never widens.
 */

export const CRM_CAMPAIGN_STATUSES = [
    'DRAFT',
    'READY',
    'PENDING_APPROVAL',
    'APPROVED',
    'SENDING',
    'PAUSED',
    'SENT',
    'CANCELLED',
    'ARCHIVED',
] as const;
export type CrmCampaignStatusValue = (typeof CRM_CAMPAIGN_STATUSES)[number];

export const CRM_CAMPAIGN_DECISION_KINDS = [
    'FREEZE',
    'REVISE',
    'SUBMIT',
    'WITHDRAW',
    'APPROVE',
    'RETURN',
    'START',
    'PAUSE',
    'RESUME',
    'CANCEL',
    'COMPLETE',
    'ARCHIVE',
] as const;
export type CrmCampaignDecisionKindValue = (typeof CRM_CAMPAIGN_DECISION_KINDS)[number];

/** The statuses a campaign's message may still change in: before sending starts. */
export const CRM_CAMPAIGN_PRE_SEND_STATUSES = ['DRAFT', 'READY', 'PENDING_APPROVAL', 'APPROVED'] as const satisfies readonly CrmCampaignStatusValue[];

/** Why an approver returned a campaign. */
export const CRM_CAMPAIGN_RETURN_CODES = ['CONTENT_CHANGES', 'TEST_SEND_PROBLEM', 'OTHER'] as const;
export type CrmCampaignReturnCode = (typeof CRM_CAMPAIGN_RETURN_CODES)[number];

/** Why a campaign was cancelled. */
export const CRM_CAMPAIGN_CANCEL_CODES = ['NO_LONGER_NEEDED', 'CONTENT_ERROR', 'AUDIENCE_ERROR', 'OTHER'] as const;
export type CrmCampaignCancelCode = (typeof CRM_CAMPAIGN_CANCEL_CODES)[number];

/** Why dispatch paused a campaign by itself (P09.2a2); a person's pause is `BY_PERSON`. */
export const CRM_CAMPAIGN_PAUSE_CODES = ['BY_PERSON', 'DISPATCH_STOPPED', 'PROVIDER_UNAVAILABLE', 'WORKSPACE_HELD', 'FORM_NOT_PUBLISHED'] as const;
export type CrmCampaignPauseCode = (typeof CRM_CAMPAIGN_PAUSE_CODES)[number];

interface Step {
    from: readonly CrmCampaignStatusValue[];
    to: CrmCampaignStatusValue;
}

/** Every step, exactly as the database admits it. */
export const CRM_CAMPAIGN_STEPS: Readonly<Record<CrmCampaignDecisionKindValue, Step>> = {
    FREEZE: { from: ['DRAFT'], to: 'READY' },
    REVISE: { from: ['PENDING_APPROVAL', 'APPROVED'], to: 'READY' },
    SUBMIT: { from: ['READY'], to: 'PENDING_APPROVAL' },
    WITHDRAW: { from: ['PENDING_APPROVAL'], to: 'READY' },
    APPROVE: { from: ['PENDING_APPROVAL'], to: 'APPROVED' },
    RETURN: { from: ['PENDING_APPROVAL'], to: 'READY' },
    START: { from: ['APPROVED'], to: 'SENDING' },
    PAUSE: { from: ['SENDING'], to: 'PAUSED' },
    RESUME: { from: ['PAUSED'], to: 'SENDING' },
    CANCEL: { from: ['PENDING_APPROVAL', 'APPROVED', 'SENDING', 'PAUSED'], to: 'CANCELLED' },
    COMPLETE: { from: ['SENDING'], to: 'SENT' },
    ARCHIVE: { from: ['DRAFT', 'READY', 'SENT', 'CANCELLED'], to: 'ARCHIVED' },
};

/** Where a decision takes a campaign in a status, or null when it is not a step from there. */
export function campaignStepTo(kind: CrmCampaignDecisionKindValue, from: CrmCampaignStatusValue): CrmCampaignStatusValue | null {
    const step = CRM_CAMPAIGN_STEPS[kind];
    return step.from.includes(from) ? step.to : null;
}

/** Whether a campaign's message may still change. */
export function isCampaignPreSend(status: CrmCampaignStatusValue): boolean {
    return (CRM_CAMPAIGN_PRE_SEND_STATUSES as readonly string[]).includes(status);
}

/**
 * The decisions a person takes through the decisions route. FREEZE and
 * REVISE have routes of their own; COMPLETE, and a pause with a code other
 * than `BY_PERSON`, are dispatch's alone.
 */
export const CRM_CAMPAIGN_PERSON_DECISIONS = [
    'SUBMIT',
    'WITHDRAW',
    'APPROVE',
    'RETURN',
    'START',
    'PAUSE',
    'RESUME',
    'CANCEL',
    'ARCHIVE',
] as const satisfies readonly CrmCampaignDecisionKindValue[];
export type CrmCampaignPersonDecision = (typeof CRM_CAMPAIGN_PERSON_DECISIONS)[number];

/** What a person is, for a campaign: a marketer, an approver, and who they are. */
export interface CrmCampaignActor {
    userId: string | null;
    isMarketer: boolean;
    isApprover: boolean;
}

/** What a campaign is, for deciding what may be done next. */
export interface CrmCampaignState {
    status: CrmCampaignStatusValue;
    frozen: boolean;
    eligibleCount: number | null;
    hasRevision: boolean;
    /** The languages the current revision was test-sent in. */
    testSentLanguages: readonly string[];
    /** Who wrote the current revision, froze the audience, and last submitted it. */
    authorUserId: string | null;
    frozenByUserId: string | null;
    submittedByUserId: string | null;
    /** Whether the workspace's campaigns are held after a restore (P09.2a2). */
    dispatchHeld?: boolean;
    /** Whether campaign sending is switched off for the deployment (the brake). */
    dispatchStopped?: boolean;
}

export type CrmCampaignAction =
    | 'revise'
    | 'testSend'
    | 'editSegment'
    | 'freeze'
    | 'submit'
    | 'withdraw'
    | 'approve'
    | 'return'
    | 'start'
    | 'pause'
    | 'resume'
    | 'cancel'
    | 'archive';

/**
 * Whether a campaign's approval would be the approver's own work: whoever
 * wrote the current revision, froze its audience or submitted it never
 * approves it (the database refuses the same, trigger
 * `crm_campaign_decision_guard`).
 */
export function isOwnCampaignWork(state: Pick<CrmCampaignState, 'authorUserId' | 'frozenByUserId' | 'submittedByUserId'>, userId: string | null): boolean {
    if (!userId) return true;
    return userId === state.authorUserId || userId === state.frozenByUserId || userId === state.submittedByUserId;
}

/** Why a campaign cannot be submitted, or null when it can. */
export function campaignSubmitBlocker(
    state: Pick<CrmCampaignState, 'status' | 'hasRevision' | 'eligibleCount' | 'testSentLanguages'>,
): 'NOT_READY' | 'NO_MESSAGE' | 'AUDIENCE_EMPTY' | 'TEST_SEND_REQUIRED' | null {
    if (state.status !== 'READY') return 'NOT_READY';
    if (!state.hasRevision) return 'NO_MESSAGE';
    if (!state.eligibleCount || state.eligibleCount < 1) return 'AUDIENCE_EMPTY';
    if (!(state.testSentLanguages.includes('bg') && state.testSentLanguages.includes('en'))) return 'TEST_SEND_REQUIRED';
    return null;
}

/**
 * What the actor may do next with a campaign: each action exactly as its
 * usecase decides it, so a page offers nothing the server would refuse.
 */
export function campaignActions(state: CrmCampaignState, actor: CrmCampaignActor): Record<CrmCampaignAction, boolean> {
    const marketer = actor.isMarketer && !!actor.userId;
    const approver = actor.isApprover && !!actor.userId;
    const step = (kind: CrmCampaignDecisionKindValue) => campaignStepTo(kind, state.status) !== null;
    const mayDispatch = (marketer || approver) && !state.dispatchHeld && !state.dispatchStopped;
    return {
        revise: marketer && isCampaignPreSend(state.status),
        testSend: marketer && isCampaignPreSend(state.status) && state.hasRevision,
        editSegment: marketer && state.status === 'DRAFT',
        freeze: marketer && step('FREEZE') && !state.frozen,
        submit: marketer && campaignSubmitBlocker(state) === null,
        withdraw: marketer && step('WITHDRAW'),
        approve: approver && step('APPROVE') && !isOwnCampaignWork(state, actor.userId),
        return: approver && step('RETURN') && !isOwnCampaignWork(state, actor.userId),
        start: mayDispatch && step('START'),
        pause: (marketer || approver) && step('PAUSE'),
        resume: mayDispatch && step('RESUME'),
        cancel: (marketer || approver) && step('CANCEL'),
        archive: marketer && step('ARCHIVE'),
    };
}
