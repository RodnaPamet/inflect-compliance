/**
 * What a person reads when the module may not ask a model, or its answer was dropped
 * (Islestone module 7.9): the message under `modules.pm.modelQuestion` for the refusal's
 * `details.reason`, one place for every page that offers a draft. The reasons are in
 * `docs/module-questions.md`. `null` for any other refusal, which has words of its own.
 */
const KEYS = {
    AI_QUESTIONS_OFF: 'offHere',
    AI_DISABLED: 'offHere',
    AI_TURNED_OFF_FOR_WORKSPACE: 'offHere',
    AI_AVAILABILITY_UNCONFIRMED: 'offHere',
    AI_PLAN_REQUIRED: 'offHere',
    AI_PLAN_UNVERIFIED: 'offHere',
    AI_NOT_IN_EDITION: 'offHere',
    LOCAL_ONLY_RESIDENCY: 'offHere',
    MODEL_NOT_CONFIGURED: 'offHere',
    MODULE_NOT_HELD: 'offHere',
    MODULE_READ_ONLY: 'offHere',
    AI_PERSON_ONLY: 'notForRole',
    AI_FACTS_NOT_YOURS: 'notForRole',
    AI_ROLE_REQUIRED: 'notForRole',
    AI_QUESTION_NOT_EVALUATED: 'notEvaluated',
    AI_STOPPED: 'stopped',
    AI_DAILY_LIMIT_REACHED: 'usedUp',
    AI_TOO_MANY_REQUESTS: 'tooFast',
    AI_NO_FACTS: 'tooLittle',
    AI_NOTHING_TO_SAY: 'tooLittle',
    AI_TOO_MANY_FACTS: 'tooMuch',
    AI_FACT_READS_AS_ORDER: 'readsAsOrder',
    AI_FACT_HOLDS_SECRET: 'holdsSecret',
    AI_MODEL_DECLINED: 'unusable',
    AI_NO_ANSWER: 'unusable',
    AI_ANSWER_HOLDS_SECRET: 'notSupported',
    AI_ANSWER_NOT_SUPPORTED: 'notSupported',
} as const;

export type QuestionRefusal = (typeof KEYS)[keyof typeof KEYS] | 'readsAsOrderSomewhere';

/** `items`: the records whose titles read as an order, by the names a person knows; the sentence without them where there are none. */
export function questionRefusal(reason: string | undefined, items: readonly string[] = []): QuestionRefusal | null {
    if (reason === undefined || !Object.hasOwn(KEYS, reason)) return null;
    const key = KEYS[reason as keyof typeof KEYS];
    return key === 'readsAsOrder' && items.length === 0 ? 'readsAsOrderSomewhere' : key;
}
