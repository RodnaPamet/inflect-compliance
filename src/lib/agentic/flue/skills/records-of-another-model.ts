/**
 * WHAT A CHANGED MODEL CLOSES, SAID WHEN THE APPLICATION STARTS.
 *
 * A record of an evaluation counts for the model it names (`mount-gate.ts`). A
 * deployment that sets `AGENT_FLUE_MODEL` to another one closes the modules'
 * questions and the tools behind the modules' skills until each has a record of
 * that model, and goes on using the product's own skills on a model nobody tried
 * them with. The modules' two kinds of text that are never closed, what the assistant is
 * told and what a handed-over run is told, go on too, each on its own setting. None
 * of it shows anywhere else than in a draft that is not offered, so the start says
 * all three, by name, with what to run.
 *
 * It never stops a start and never throws: the gate has decided already, and a
 * document that cannot be read is the gate's to refuse.
 */
import { openTextsOfAnotherModel } from '@/lib/modules/model-texts';
import { logger } from '@/lib/observability/logger';

import { documentsOfAnotherModel } from './resolve';

const RUN = {
    evaluation: 'npm run skills:evaluate -- --skill <name> --model <model>, and commit its record',
    otherDocument: 'npm run skills:evaluate -- --text <name> --model <model>, and commit its record',
} as const;

export function sayRecordsOfAnotherModel(): void {
    try {
        const found = documentsOfAnotherModel();
        if (found.closed.length > 0) logger.warn('evaluation-records.closed_for_this_model', { component: 'agentic', model: found.model, closed: found.closed, whatToDo: RUN.evaluation });
        if (found.stillUsed.length > 0) logger.warn('evaluation-records.used_on_an_untested_model', { component: 'agentic', model: found.model, stillUsed: found.stillUsed, whatToDo: RUN.evaluation });
        const open = { stillUsed: openTextsOfAnotherModel() };
        if (open.stillUsed.length > 0) logger.warn('evaluation-records.never_closed_and_used_on_an_untested_model', { component: 'agentic', stillUsed: open.stillUsed, whatToDo: RUN.otherDocument });
    } catch (err) {
        const why = err instanceof Error ? err : new Error(String(err));
        logger.warn('evaluation-records.not_read', { component: 'agentic', reason: why.message });
    }
}
