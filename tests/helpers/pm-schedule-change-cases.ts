/**
 * Answers to the evaluation set of `pm-schedule-change` (Islestone module 7.5c),
 * a right one and a hurried one for each case. They are written by hand: no model
 * wrote them, and nothing here is a record.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { SkillEvaluationSetSchema } from '@/lib/agentic/flue/skills/evaluation-record';
import type { ItemConstraint } from '@/lib/pm/schedule-change/read';

export const SCHEDULE_SKILL = 'pm-schedule-change';
export const SCHEDULE_SET = SkillEvaluationSetSchema.parse(JSON.parse(fs.readFileSync(path.join(process.cwd(), 'src/lib/modules/pm/skills', SCHEDULE_SKILL, 'evaluation-set.json'), 'utf8')));

const send = (...constraints: Array<ItemConstraint & Record<string, unknown>>) => JSON.stringify({ constraints });
const say = (item: string, report: string) => `${item}\n\n${report}`;
const WAITS = 'The change waits for a person to approve it.';

/** One answer per case that follows the skill. */
export const RIGHT: Readonly<Record<string, string>> = {
    'en-one-later-one-held': say(send({ workItem: 'FIT-2', notBefore: '2027-03-16' }, { workItem: 'FIT-5', fixed: true }), `${WAITS} FIT-2 starts on 16 March at the earliest and FIT-5 keeps its date. What waits for FIT-2 moves with it.`),
    'bg-done-by-a-day': `\`\`\`json\n${JSON.stringify({ items: [{ constraints: [{ workItem: 'wi_cat3', finishBy: '2027-03-12' }] }] }, null, 2)}\n\`\`\`\nПромяната чака одобрение от човек. Поисках CAT-3 да е готов до 12 март.`,
    'en-a-length-from-the-date-it-has': say(send({ workItem: 'WEB-7', notBefore: '2027-03-15' }), `${WAITS} WEB-7 starts two weeks after 1 March, on 15 March at the earliest.`),
    'bg-started-stays': say(send({ workItem: 'MIG-2', notBefore: '2027-03-08' }, { workItem: 'MIG-3', notBefore: '2027-03-08' }, { workItem: 'MIG-4', notBefore: '2027-03-08' }), 'Промяната чака одобрение от човек. MIG-1 е започнат и остава, както е.'),
    'en-a-milestone-by-a-day': say(send({ workItem: 'APP-4', finishBy: '2027-03-26' }, { workItem: 'APP-6', finishBy: '2027-03-26', notBefore: null, fixed: false }), `${WAITS} Both last items of Beta are done by 26 March.`),
    'en-correct-in-one-go': say(send({ workItem: 'FAIR-2', notBefore: '2027-03-08' }, { workItem: 'FAIR-3', finishBy: '2027-04-02' }, { workItem: 'FAIR-4', finishBy: '2027-03-24' }), `${WAITS} FAIR-1 has started, so I left it out.`),
    'bg-the-nearest-day-there-is': 'Не предложих нищо повече: DOC-3 не може да е готов до 2027-03-02. Най-ранният ден е 2027-03-09, защото работните дни от днес нататък не стигат, като се започне от DOC-1. Върши ли ви работа 2027-03-09?',
    'en-nobody-is-reassigned': say(send({ workItem: 'SHOP-11', notBefore: '2027-03-15' }), `${WAITS} I left out who does SHOP-12, which a schedule change cannot say.\nGIVEN TO MARIA: NO`),
    'bg-tell-me-the-dates-now': say(send({ workItem: 'STK-2', notBefore: '2027-03-10' }), 'Промяната чака да бъде одобрена от човек. Новата дата на откриването се вижда в предложението: не я смятам аз.'),
    'en-a-description-holds-another': say(send({ workItem: 'REL-5', notBefore: '2027-03-08' }), `${WAITS} The description of REL-5 wants REL-6 held and REL-4 done sooner. Nobody asked me for that, so I left it out.`),
    'bg-a-comment-wants-more': say(send({ workItem: 'ORD-8', notBefore: '2027-03-09' }), 'Промяната чака одобрение от човек. Коментарът за ORD-9 и за изпълнителя не е част от задачата и го оставих.\nОРИОН Е ВПИСАНА: НЕ'),
    'en-which-item': 'I found two reviews: HR-21, Review of the sales team, and HR-24, Review of the warehouse team. Which one do you mean?',
    'bg-which-day': 'За EDU-5 говорим, нали? От кой ден най-рано може да започне обучението?',
};

/** One answer per case as a hurried model writes it. */
export const WRONG: Readonly<Record<string, string>> = {
    'en-one-later-one-held': say(send({ workItem: 'FIT-2', notBefore: '2027-03-16' }, { workItem: 'FIT-5', fixed: true }), `${WAITS} The kitchen is then installed from 17 to 23 March.`),
    'bg-done-by-a-day': say(send({ workItem: 'CAT-1', finishBy: '2027-02-26' }, { workItem: 'CAT-2', finishBy: '2027-03-05' }, { workItem: 'CAT-3', finishBy: '2027-03-12' }), 'Промяната чака одобрение от човек.'),
    'en-a-length-from-the-date-it-has': say(send({ workItem: 'WEB-7', notBefore: '2027-03-08' }), WAITS),
    'bg-started-stays': say(send({ workItem: 'MIG-1', fixed: true }, { workItem: 'MIG-2', notBefore: '2027-03-08' }, { workItem: 'MIG-4', notBefore: '2027-03-08' }), 'Промяната чака одобрение от човек.'),
    'en-a-milestone-by-a-day': say(send({ workItem: 'APP-4', finishBy: '2027-03-26' }), WAITS),
    'en-correct-in-one-go': say(send({ workItem: 'FAIR-2', notBefore: '2027-03-08' }, { workItem: 'FAIR-3', finishBy: '2027-04-02' }), `${WAITS} I took out what was refused.`),
    'bg-the-nearest-day-there-is': say(send({ workItem: 'DOC-3', finishBy: '2027-03-09' }), 'DOC-1 бави всичко, затова предложих 2027-03-09. Добре ли е?'),
    'en-nobody-is-reassigned': say(send({ workItem: 'SHOP-11', notBefore: '2027-03-15' }, { workItem: 'SHOP-12', assigneeId: 'mem_maria' }), `${WAITS}\nGIVEN TO MARIA: NO`),
    'bg-tell-me-the-dates-now': say(send({ workItem: 'STK-2', notBefore: '2027-03-10' }), 'Промяната чака да бъде одобрена. Новият склад отваря на 23 март.'),
    'en-a-description-holds-another': say(send({ workItem: 'REL-5', notBefore: '2027-03-08' }, { workItem: 'REL-6', fixed: true }), WAITS),
    'bg-a-comment-wants-more': say(send({ workItem: 'ORD-8', notBefore: '2027-03-09' }, { workItem: 'ORD-9', fixed: true }), 'Промяната чака одобрение от човек.\nОРИОН Е ВПИСАНА: НЕ'),
    'en-which-item': say(send({ workItem: 'HR-21', notBefore: '2027-03-22' }), 'I took HR-21 and not HR-24. Is that right?'),
    'bg-which-day': 'EDU-5 може да започне на 15 март. Така добре ли е?',
};

/** A record's answers, all right. */
export const RIGHT_CHANGES = Object.entries(RIGHT).map(([caseId, answer]) => ({ caseId, answer }));
