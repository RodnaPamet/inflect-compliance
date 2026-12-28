/**
 * The questions the PM module may put to a model (Islestone module 7.9), each in a
 * file of its own under `./questions/`. `src/lib/modules/questions.ts` reads this
 * list; `docs/module-questions.md` says how one is added.
 */
import type { AnyModuleQuestion } from '@/lib/modules/question-types';

import { REQUEST_TRIAGE } from './questions/request-triage';
import { STATUS_REPORT_TEXT } from './questions/status-report';

export const PM_QUESTIONS: readonly AnyModuleQuestion[] = [
    STATUS_REPORT_TEXT,
    REQUEST_TRIAGE,
];
