/**
 * What a person is told when the module's question to an AI model was refused
 * (Islestone module 7.2b, 7.4d): the door's code (`details.reason`,
 * `docs/module-questions.md`) to a key under `modules.pm.modelQuestion`. One
 * place for every page that asks one. The server's own sentence is in English
 * and for whoever calls the API.
 */
const MESSAGES = {
    AI_QUESTIONS_OFF: 'off',
    AI_DISABLED: 'off',
    AI_NOT_IN_EDITION: 'off',
    MODEL_NOT_CONFIGURED: 'off',
    AI_PLAN_REQUIRED: 'plan',
    AI_TURNED_OFF_FOR_WORKSPACE: 'workspaceOff',
    LOCAL_ONLY_RESIDENCY: 'localOnly',
    MODULE_NOT_HELD: 'role',
    AI_PERSON_ONLY: 'role',
    AI_FACTS_NOT_YOURS: 'role',
    AI_ROLE_REQUIRED: 'role',
    MODULE_READ_ONLY: 'readOnly',
    AI_QUESTION_NOT_EVALUATED: 'notEvaluated',
    AI_STOPPED: 'stopped',
    AI_MONTH_USED_UP: 'monthUsedUp',
    AI_DAILY_LIMIT_REACHED: 'usedUp',
    AI_TOO_MANY_REQUESTS: 'tooFast',
    AI_AVAILABILITY_UNCONFIRMED: 'unsure',
    AI_PLAN_UNVERIFIED: 'unsure',
    AI_NO_FACTS: 'nothing',
    AI_NOTHING_TO_SAY: 'nothing',
    AI_TOO_MANY_FACTS: 'tooMuch',
    AI_FACT_READS_AS_ORDER: 'order',
    AI_FACT_HOLDS_SECRET: 'secret',
    AI_MODEL_DECLINED: 'declined',
    AI_NO_ANSWER: 'unusable',
    AI_ANSWER_HOLDS_SECRET: 'answerSecret',
    AI_ANSWER_NOT_SUPPORTED: 'notSupported',
} as const;

export type ModelQuestionMessage = (typeof MESSAGES)[keyof typeof MESSAGES];

/**
 * The message for a refusal's code, or null where the refusal is not the door's:
 * a record that is gone or was changed says that itself. `order` takes `items`,
 * the names of the records at fault (`factsAtFault`); where there is none to
 * name, `orderUnnamed` is the sentence.
 */
export function modelQuestionMessage(reason: string | undefined): ModelQuestionMessage | null {
    return reason !== undefined && Object.hasOwn(MESSAGES, reason) ? MESSAGES[reason as keyof typeof MESSAGES] : null;
}

/** The facts that read like an order, by the ids the module gave them. */
export function factsAtFault(details: unknown): string[] {
    const facts = (details as { facts?: unknown } | null | undefined)?.facts;
    return Array.isArray(facts) ? facts.filter((f): f is string => typeof f === 'string') : [];
}
