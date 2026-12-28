/**
 * Whether a page offers its button that asks an AI model (Islestone module
 * 7.2b), as the server decided it (`usecases/pm/question-offer.ts`):
 *
 *   - `ask`: the button is there. What stands in the way for an hour (the day's
 *     number, a stop) is said when it is pressed;
 *   - `switchedOff`: the workspace has it switched off, and this person can
 *     switch it on: they are told by which setting, and see no button;
 *   - `null`: it cannot be used here, or not by this person, and the page says
 *     nothing of it.
 */
export type QuestionOffer = { readonly ask: true } | { readonly ask: false; readonly switchedOff: 'AI_TURNED_OFF_FOR_WORKSPACE' | 'LOCAL_ONLY_RESIDENCY' } | null;
