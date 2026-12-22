/**
 * What the error dictionary's collector counts as a sentence a person can be
 * shown (`scripts/error-i18n/sources.ts`): one line of source per rule. The
 * dictionary's own coverage of what it finds is `coverage.test.ts`.
 */
import { sentencesRaisedIn } from '../../../scripts/error-i18n/sources';

const raised = (source: string) => sentencesRaisedIn('src/example.ts', source).map((s) => s.sentence);

describe('the error sentence collector', () => {
    it('takes the first argument of a factory and of an error class, values as numbered places', () => {
        expect(raised("throw notFound('Control not found');")).toEqual(['Control not found']);
        expect(raised('throw new ConflictError(`Control ${code} is used ${n} times`, { reason });')).toEqual(['Control {0} is used {1} times']);
        expect(raised("throw new AppError('This form is not taking requests right now.', 'FORM_RESTING', 429);")).toEqual(['This form is not taking requests right now.']);
    });

    it("takes the fifth argument of the PM module's audited refusal, and none of the others", () => {
        expect(raised("await refusePm(ctx, 'TimeEntry', 'the entry id', 'NOT_A_PERSON', 'Time is recorded by a person.');")).toEqual(['Time is recorded by a person.']);
        // Its message in a variable, or left out, is no sentence here.
        expect(raised("await refusePm(ctx, 'TimeEntry', id, 'NOT_A_PERSON', message);")).toEqual([]);
        expect(raised("await refusePm(ctx, 'TimeEntry', 'the entry id', 'NOT_A_PERSON');")).toEqual([]);
    });

    it('takes both sentences of a choice, and neither when one side is a variable', () => {
        expect(raised("throw forbidden(own ? 'You may not change it.' : 'Only its author can change it.', { reason });")).toEqual(['You may not change it.', 'Only its author can change it.']);
        expect(raised('throw badRequest(err instanceof Error ? err.message : `Invalid ${key}`);')).toEqual([]);
    });

    it('takes what an error class of its own hands to super, and the default it hands on', () => {
        expect(raised("class Refused extends AppError { constructor() { super('The service refused the change.', 'REFUSED', 409); } }")).toEqual(['The service refused the change.']);
        expect(raised("class Down extends AppError { constructor(message = 'The service is unavailable.') { super(message, 'DOWN', 503); } }")).toEqual(['The service is unavailable.']);
        expect(raised('class Told extends AppError { constructor(message: string) { super(message, "TOLD", 400); } }')).toEqual([]);
        // An ordinary error's message is a log's.
        expect(raised("class Broke extends Error { constructor() { super('an invariant broke'); } }")).toEqual([]);
    });

    it("takes a fixed `error` of a route's own answer, and not a code chosen there", () => {
        expect(raised("return jsonResponse({ error: 'No such file here' }, { status: 404 });")).toEqual(['No such file here']);
        expect(raised("return jsonResponse({ error: denied ? 'forbidden' : 'unauthorized' }, { status });")).toEqual([]);
    });

    it('leaves a bare code, a leading code and an ordinary error alone', () => {
        expect(raised("throw badRequest('INVALID_SARIF');")).toEqual([]);
        expect(raised("throw badRequest('CARD_NAMES_NO_KEY: the card names no key');")).toEqual(['the card names no key']);
        expect(raised("throw new Error('an invariant broke');")).toEqual([]);
    });

    it('says the line each is raised on', () => {
        expect(sentencesRaisedIn('src/example.ts', "\n\nthrow gone('This link has expired');")).toEqual([{ sentence: 'This link has expired', line: 3 }]);
    });
});
