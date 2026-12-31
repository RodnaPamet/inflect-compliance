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
    AI_QUESTION_PAUSED: 'paused',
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

/** The messages that take `items`, the names of the records at fault, each with the sentence for when there is none to name. */
const UNNAMED = { order: 'orderUnnamed', secret: 'secretUnnamed' } as const;

/**
 * The message for a refusal's code, or null where the refusal is not the door's:
 * a record that is gone or was changed says that itself.
 */
export function modelQuestionMessage(reason: string | undefined): ModelQuestionMessage | null {
    return reason !== undefined && Object.hasOwn(MESSAGES, reason) ? MESSAGES[reason as keyof typeof MESSAGES] : null;
}

/** Whether a message is about records that a person can look at, so that they are to be named. */
export const namesRecords = (message: ModelQuestionMessage): message is keyof typeof UNNAMED => Object.hasOwn(UNNAMED, message);

/** The sentence of such a message for these names, of `modules.pm.modelQuestion`. */
export function sayWithNames(
    t: (key: keyof typeof UNNAMED | (typeof UNNAMED)[keyof typeof UNNAMED], values?: { items: string }) => string,
    message: keyof typeof UNNAMED,
    names: readonly string[],
): string {
    return names.length > 0 ? t(message, { items: names.join(', ') }) : t(UNNAMED[message]);
}

/** A name that is itself the text at fault: whole for an order, its start alone for a secret, which must not be shown again. */
export const nameAtFault = (message: keyof typeof UNNAMED, name: string): string => (message === 'secret' ? `${[...name].slice(0, 3).join('')}…` : name);

/** The facts at fault, by the ids the module gave them. */
export function factsAtFault(details: unknown): string[] {
    const facts = (details as { facts?: unknown } | null | undefined)?.facts;
    return Array.isArray(facts) ? facts.filter((f): f is string => typeof f === 'string') : [];
}
