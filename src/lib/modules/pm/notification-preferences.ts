/**
 * What a member hears about from the PM module, per type of notification, and
 * how the workspace's settings cap it (Islestone module A12e; Islestone's
 * `src/lib/notifications/preferences.ts`, same licensor; its owner decision 132).
 *
 * Per type a member chooses the bell, on or off, and email: OFF, IMMEDIATE
 * (only the direct types) or DAILY (the morning digest, its decision 133).
 *
 * The workspace is the ceiling: a type it muted in-app rings nobody, and with
 * its email switched off nobody is mailed. A member's choice only narrows. The
 * digest lists a type's unread bells, so DAILY needs the bell on, except for
 * due dates, which the digest reads from the items themselves.
 *
 * Client-safe (types only from `@prisma/client`): the preferences page, the
 * usecases, the bell writer and the digest read this one table and this one
 * resolution, so the page never offers what the writers would not do.
 */
import type { EmailDelivery, NotificationType } from '@prisma/client';

import type { ModuleDeploymentSwitch } from '@/lib/modules/manifest-types';

export interface PreferenceChoice {
    inApp: boolean;
    email: EmailDelivery;
}

/**
 * What a bell is about, a page's body or a comment on it both `page` (A26a). A submitted timesheet is somebody else's week, for
 * whoever approves weeks; `ownWeek` is the reader's own (A20a), and so is
 * `ownTimeOff` (A21a), and `ownCalendar` an event in the calendar they connected (A18b). `ownReply` is an email they sent (A38a).
 * `automationRules` is for whoever manages rules, and `ruleWords` a rule's notice
 * about neither an item nor a page: its own words, to whom it was sent (A35c). `webhook` is one of the workspace's (A37d), and so is `chatConnection` (A38b), which a channel of one is about too (A38e). An `import` (A39a) is read by whoever may import. A `statusReport` (7.4c) by whoever reads its project's Status page.
 */
export type BellAbout = 'workItem' | 'page' | 'checklistRecord' | 'statusReport' | 'intakeRequest' | 'timesheet' | 'ownWeek' | 'ownTimeOff' | 'ownCalendar' | 'ownReply' | 'automationRules' | 'ruleWords' | 'webhook' | 'chatConnection' | 'import';

interface PreferenceRule {
    /** What a member with no row of their own gets. */
    readonly default: PreferenceChoice;
    /** Whether "at once" is offered. The CHECK `PmNotificationPreference_immediate_types` holds the same list. */
    readonly immediate: boolean;
    /** Rung in the bell alone: no email is offered. The CHECK `PmNotificationPreference_in_app_only_types` holds the same list. */
    readonly inAppOnly?: true;
    /** Never taken in the daily digest, whose email carries no attachment (A33e). The CHECK `PmNotificationPreference_no_daily_types` holds the same list. */
    readonly noDaily?: true;
    /** What the digest lists for a DAILY choice: the type's unread bells, or the work items themselves. */
    readonly digest: 'bells' | 'items';
    /** What its bell is about, which decides who may still read it (`bellSubject`); null where each bell's key says it. */
    readonly about: BellAbout | null;
    /**
     * The deployment's switch its writer waits on, for a type that came with its writer in one release
     * (7.4c): closed, nobody chooses about it, so no row holds a value an older release cannot read.
     */
    readonly opensWith?: ModuleDeploymentSwitch;
}

const rules = <T extends NotificationType>(m: Record<T, PreferenceRule>): Readonly<Record<T, PreferenceRule>> => m;

/**
 * Every type the module writes today, in the page's order; an area that adds
 * a type adds its line (`tests/unit/pm/notification-preferences.test.ts`
 * holds the list equal to the sentences'). Islestone's defaults: the bell on
 * for all; email at once for what is asked of the person, in the digest for
 * due dates, watched items and comments on watched pages, none for intake. Of a review (its owner decision
 * 161): a request and a return at once, the reminders in the digest, a
 * completion in the bell only. A returned timesheet is mailed
 * at once, the other timesheet bells are not (its owner decision 276), and so is a
 * checklist section's sign-off asked of them (A33d; its owner decision 475). A completed
 * checklist record is mailed at once or not at all, because its email carries the
 * record's PDF and the digest carries none (A33e; 475). Time off
 * another person changed is told in the bell alone (its owner decision 300), and
 * so is a file the malware check holds (its owner decisions 462 and 463), and a
 * webhook put on hold (its owner decision 656). An automation
 * rule's notice is in the digest unless they choose otherwise (its owner decision 638),
 * and what is told about the rules themselves in the bell alone and an
 * import that ended (734). A comment on a watched item is off until they turn
 * it on, in the bell and by email (its owner decision 714): a watched item's own
 * bell says so already. An emailed reply that was not posted is told in the bell
 * alone (757), so that no auto-responder can loop with it. Of an agent session on
 * a work item (6.3b), its question is mailed at once, since the agent waits for the
 * answer; its end is in the digest, and its start in the bell only. A status report's
 * draft that waits for its writer and a filed one sent to its list are mailed at once
 * (7.4c), as a completed checklist record is; the digest may carry them, since their
 * email holds a link and no file.
 */
export const PREFERENCE_RULES = rules({
    PM_WORK_ITEM_ASSIGNED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'workItem' },
    PM_WORK_ITEM_WAITING_ON: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'workItem' },
    PM_WORK_ITEM_MENTIONED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'workItem' },
    PM_WORK_ITEM_REVIEW_REQUESTED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'workItem' },
    PM_WORK_ITEM_REVIEW_RETURNED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'workItem' },
    PM_WORK_ITEM_REVIEW_COMPLETED: { default: { inApp: true, email: 'OFF' }, immediate: false, digest: 'bells', about: 'workItem' },
    PM_WORK_ITEM_REVIEW_DUE: { default: { inApp: true, email: 'DAILY' }, immediate: false, digest: 'bells', about: 'workItem' },
    PM_WORK_ITEM_WATCH_UPDATE: { default: { inApp: true, email: 'DAILY' }, immediate: false, digest: 'bells', about: 'workItem' },
    PM_WORK_ITEM_COMMENTED: { default: { inApp: false, email: 'OFF' }, immediate: true, digest: 'bells', about: 'workItem' },
    PM_WORK_ITEM_DUE: { default: { inApp: true, email: 'DAILY' }, immediate: false, digest: 'items', about: 'workItem' },
    PM_DELEGATE_STARTED: { default: { inApp: true, email: 'OFF' }, immediate: true, digest: 'bells', about: 'workItem' },
    PM_DELEGATE_QUESTION: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'workItem' },
    PM_DELEGATE_ENDED: { default: { inApp: true, email: 'DAILY' }, immediate: true, digest: 'bells', about: 'workItem' },
    PM_PAGE_MENTIONED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'page' },
    PM_PAGE_COMMENTED: { default: { inApp: true, email: 'DAILY' }, immediate: false, digest: 'bells', about: 'page' },
    PM_INTAKE_REQUEST_RECEIVED: { default: { inApp: true, email: 'OFF' }, immediate: false, digest: 'bells', about: 'intakeRequest' },
    PM_INTAKE_REQUEST_WOKEN: { default: { inApp: true, email: 'OFF' }, immediate: false, digest: 'bells', about: 'intakeRequest' },
    PM_TIMESHEET_SUBMITTED: { default: { inApp: true, email: 'OFF' }, immediate: false, digest: 'bells', about: 'timesheet' },
    PM_TIMESHEET_RETURNED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'ownWeek' },
    PM_TIMESHEET_APPROVED: { default: { inApp: true, email: 'OFF' }, immediate: false, digest: 'bells', about: 'ownWeek' },
    PM_TIMESHEET_REMINDER: { default: { inApp: true, email: 'OFF' }, immediate: false, digest: 'bells', about: 'ownWeek' },
    PM_TIME_OFF_CHANGED_BY_OTHER: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'ownTimeOff' },
    PM_CALENDAR_CHANGE_NOT_APPLIED: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'ownCalendar' },
    PM_EMAIL_COMMENT_NOT_POSTED: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'ownReply' },
    PM_FILE_QUARANTINED: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'workItem' },
    PM_FILE_UNCHECKED: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'workItem' },
    PM_CHECKLIST_SIGN_OFF_REQUESTED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'checklistRecord' },
    PM_CHECKLIST_RECORD_COMPLETED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, noDaily: true, digest: 'bells', about: 'checklistRecord' },
    PM_STATUS_REPORT_DRAFTED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'statusReport', opensWith: 'PM_STATUS_REPORT_SENDING' },
    PM_STATUS_REPORT_FILED: { default: { inApp: true, email: 'IMMEDIATE' }, immediate: true, digest: 'bells', about: 'statusReport', opensWith: 'PM_STATUS_REPORT_SENDING' },
    PM_AUTOMATION_NOTICE: { default: { inApp: true, email: 'DAILY' }, immediate: true, digest: 'bells', about: null },
    PM_AUTOMATION_RULE_HELD: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'automationRules' },
    PM_AUTOMATION_LIMIT_REACHED: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'automationRules' },
    PM_AUTOMATION_AUTHOR_LEFT: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'automationRules' },
    PM_WEBHOOK_HELD: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'webhook' },
    PM_CHAT_CONNECTION_STOPPED: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'chatConnection' },
    PM_CHAT_CHANNEL_REMOVED: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'chatConnection' },
    PM_IMPORT_COMPLETED: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'import' },
    PM_IMPORT_FAILED: { default: { inApp: true, email: 'OFF' }, immediate: false, inAppOnly: true, digest: 'bells', about: 'import' },
});

export type PreferenceType = keyof typeof PREFERENCE_RULES;

export const PREFERENCE_TYPES = Object.keys(PREFERENCE_RULES) as [PreferenceType, ...PreferenceType[]];

/**
 * What a guest of a project is told (8.4g): what names them, what they are to do or
 * watch, and files they sent. Reviews, sign-offs, records and reports go to people who
 * hold the key to answer or read them (`may` of each writer), and the rest is about the
 * workspace. A guest gets no daily digest, which speaks of all somebody's work here, so
 * what a member may take daily reaches a guest in the bell alone.
 */
export const GUEST_PREFERENCE_TYPES: ReadonlySet<PreferenceType> = new Set<PreferenceType>([
    'PM_WORK_ITEM_ASSIGNED',
    'PM_WORK_ITEM_WAITING_ON',
    'PM_WORK_ITEM_MENTIONED',
    'PM_WORK_ITEM_WATCH_UPDATE',
    'PM_WORK_ITEM_COMMENTED',
    'PM_WORK_ITEM_DUE',
    'PM_PAGE_MENTIONED',
    'PM_PAGE_COMMENTED',
    'PM_FILE_QUARANTINED',
    'PM_FILE_UNCHECKED',
]);

/** The switch a type's writer waits on, or null when it waits on none. */
export function switchOfType(type: PreferenceType): ModuleDeploymentSwitch | null {
    const rule: PreferenceRule = PREFERENCE_RULES[type];
    return rule.opensWith ?? null;
}

/** The type of the due dates, whose digest section is read from the items. */
export const DUE_TYPE = 'PM_WORK_ITEM_DUE' satisfies PreferenceType;

export const isPreferenceType = (type: string): type is PreferenceType => Object.hasOwn(PREFERENCE_RULES, type);

/** The email choices, in the page's order. */
export const EMAIL_DELIVERIES = ['OFF', 'IMMEDIATE', 'DAILY'] as const satisfies readonly EmailDelivery[];

/** The email choices a type offers. */
export function emailChoicesFor(type: PreferenceType): EmailDelivery[] {
    const rule: PreferenceRule = PREFERENCE_RULES[type];
    return EMAIL_DELIVERIES.filter((d) => d === 'OFF' || (!rule.inAppOnly && (d === 'IMMEDIATE' ? rule.immediate : !rule.noDaily)));
}

/** What the workspace's settings allow (`TenantNotificationSettings`). */
export interface PreferenceCeiling {
    emailEnabled: boolean;
    mutedInAppTypes: readonly NotificationType[];
}

/** Why a cell is capped below the member's choice. */
export type PreferenceCap = 'WORKSPACE_MUTED' | 'WORKSPACE_EMAIL_OFF' | 'BELL_OFF';

export interface ResolvedDelivery {
    /** What the member chose, or the type's default. */
    chosen: PreferenceChoice;
    isDefault: boolean;
    /** What the writers do. */
    inApp: boolean;
    email: EmailDelivery;
    /** Set when the bell is off although the member chose it on. */
    inAppCap: PreferenceCap | null;
    /** Set when email is narrower than the member chose. */
    emailCap: PreferenceCap | null;
}

/** The one resolution: the member's choice, or the default, under the workspace's ceiling. */
export function resolveDelivery(type: PreferenceType, stored: { inApp: boolean; emailDelivery: EmailDelivery } | null, ceiling: PreferenceCeiling): ResolvedDelivery {
    const rule: PreferenceRule = PREFERENCE_RULES[type];
    const chosen: PreferenceChoice = stored ? { inApp: stored.inApp, email: stored.emailDelivery } : { ...rule.default };
    // A type that stopped offering "at once" would leave such a row: never louder than the type allows, never silently off.
    if (chosen.email === 'IMMEDIATE' && !rule.immediate) chosen.email = 'DAILY';
    // And a stored "daily" of a type the digest never carries: at once, never silently off.
    if (chosen.email === 'DAILY' && rule.noDaily) chosen.email = 'IMMEDIATE';
    if (rule.inAppOnly) chosen.email = 'OFF';

    const muted = ceiling.mutedInAppTypes.includes(type);
    const inApp = chosen.inApp && !muted;
    let email = chosen.email;
    let emailCap: PreferenceCap | null = null;
    if (email !== 'OFF' && !ceiling.emailEnabled) {
        email = 'OFF';
        emailCap = 'WORKSPACE_EMAIL_OFF';
    } else if (email === 'DAILY' && !inApp && rule.digest === 'bells') {
        // The digest lists this type's unread bells: with none there is nothing to send.
        email = 'OFF';
        emailCap = muted ? 'WORKSPACE_MUTED' : 'BELL_OFF';
    }
    return { chosen, isDefault: !stored, inApp, email, inAppCap: chosen.inApp && muted ? 'WORKSPACE_MUTED' : null, emailCap };
}

/** Why a choice cannot be saved, or null: an email of a type told in the bell alone, "at once" or the daily digest where the type does not offer it, a digest of a type whose bell is off. */
export function choiceRefusal(type: PreferenceType, choice: PreferenceChoice): 'EMAIL_NOT_OFFERED' | 'IMMEDIATE_NOT_OFFERED' | 'DAILY_NOT_OFFERED' | 'DAILY_NEEDS_IN_APP' | null {
    const rule: PreferenceRule = PREFERENCE_RULES[type];
    if (choice.email !== 'OFF' && rule.inAppOnly) return 'EMAIL_NOT_OFFERED';
    if (choice.email === 'IMMEDIATE' && !rule.immediate) return 'IMMEDIATE_NOT_OFFERED';
    if (choice.email === 'DAILY' && rule.noDaily) return 'DAILY_NOT_OFFERED';
    if (choice.email === 'DAILY' && !choice.inApp && rule.digest === 'bells') return 'DAILY_NEEDS_IN_APP';
    return null;
}

/** One type as the preferences page shows it. */
export interface PreferenceRowData {
    type: PreferenceType;
    inApp: boolean;
    email: EmailDelivery;
    isDefault: boolean;
    effectiveInApp: boolean;
    effectiveEmail: EmailDelivery;
    inAppCap: PreferenceCap | null;
    emailCap: PreferenceCap | null;
    emailChoices: EmailDelivery[];
}

export interface PreferencesData {
    rows: PreferenceRowData[];
}
