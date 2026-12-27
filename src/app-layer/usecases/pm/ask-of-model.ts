/**
 * One question of the module's to a model, and then how the month stands (Islestone
 * module 8.1c). Every question of the module's is asked here, so none is asked without
 * that. A file of its own because the end of an agent's run looks at the month too, and
 * must not bring the door to a model with it wherever an agent's tools are read.
 */
import type { RequestContext } from '@/app-layer/types';
import { askModuleQuestion, type ModuleAnswer } from '@/app-layer/usecases/module-answers';
import type { AnswerLanguage, ModuleQuestion } from '@/lib/modules/question-types';

import { tellOfAiUse } from './ai-use';

/** Put the question through the door. The call used tokens whatever came of the answer, so the month is looked at after a refused one too. */
export async function askOfModel<Input>(ctx: RequestContext, question: ModuleQuestion<Input>, input: Input, how: { readonly language: AnswerLanguage }): Promise<ModuleAnswer> {
    try {
        return await askModuleQuestion(ctx, question, input, how);
    } finally {
        await tellOfAiUse(ctx);
    }
}
