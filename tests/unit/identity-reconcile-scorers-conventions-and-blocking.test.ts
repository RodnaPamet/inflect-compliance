/**
 * Step 4a's scorers and blockers on the inputs the corpus does not exercise:
 * a pre-parsed convention, a match reached only through transliteration, a
 * candidate with no full name, employees whose names give no username, and the
 * counter-stripping path of the convention blocker.
 */
import {
    SCORER_WEIGHTS,
    makeConventionBlocker,
    makeConventionScorer,
    makeFamilyNameBlocker,
    makeSimilarityScorer,
} from '@/lib/identity/reconcile/scorers';
import { parseConvention } from '@/lib/identity/reconcile/conventions';
import {
    normaliseEmail,
    normaliseName,
    normaliseUsername,
} from '@/lib/identity/reconcile/normalise';
import type {
    CanonicalAccount,
    RosterEmployee,
    ScorerContext,
} from '@/lib/identity/reconcile/engine';

function employee(id: string, over: Partial<RosterEmployee> = {}): RosterEmployee {
    return { id, fullName: '', status: 'ACTIVE', ...over };
}

function contextFor(account: CanonicalAccount): ScorerContext {
    return {
        accountName: normaliseName(account.displayName),
        accountEmail: normaliseEmail(account.email),
        accountUsername: normaliseUsername(account.accountKey),
        now: '2026-12-01T00:00:00Z',
    };
}

const cyrillic = employee('e-bg', { givenName: 'Иван', familyName: 'Петров', fullName: 'Иван Петров' });

describe('makeConventionScorer', () => {
    it('accepts an already-parsed convention and scores a direct match at full weight', () => {
        const roster = [employee('e1', { givenName: 'Maria', familyName: 'Petrova', fullName: 'Maria Petrova' })];
        const scorer = makeConventionScorer(parseConvention('{f}{last}'), roster);
        const account: CanonicalAccount = { accountKey: 'mpetrova' };
        expect(scorer(account, roster[0], contextFor(account))).toEqual([
            { kind: 'USERNAME_CONVENTION', score: SCORER_WEIGHTS.CONVENTION, evidence: '{f}{last}' },
        ]);
    });

    it('docks a match reached through transliteration and names the scheme', () => {
        const scorer = makeConventionScorer('{f}{last}', [cyrillic]);
        const account: CanonicalAccount = { accountKey: 'ipetrov' };
        const [signal] = scorer(account, cyrillic, contextFor(account));
        expect(signal.kind).toBe('USERNAME_CONVENTION');
        expect(signal.score).toBe(SCORER_WEIGHTS.CONVENTION_TRANSLITERATED);
        expect(signal.evidence).toBe('{f}{last} via bg-streamlined-2009');
    });

    it('emits nothing for a candidate the convention does not name', () => {
        const other = employee('e-other', { givenName: 'Elena', familyName: 'Georgieva', fullName: 'Elena Georgieva' });
        const scorer = makeConventionScorer('{f}{last}', [cyrillic, other]);
        const account: CanonicalAccount = { accountKey: 'ipetrov' };
        expect(scorer(account, other, contextFor(account))).toEqual([]);
    });
});

describe('makeSimilarityScorer', () => {
    it('builds the candidate name from its parts when the full name is blank', () => {
        const scorer = makeSimilarityScorer();
        const candidate = employee('e1', { givenName: 'Georgi', familyName: 'Dimitrov' });
        const account: CanonicalAccount = { accountKey: 'gd', displayName: 'Georgi Dimitrov' };
        const [signal] = scorer(account, candidate, contextFor(account));
        expect(signal.kind).toBe('SIMILARITY');
        expect(signal.score).toBe(SCORER_WEIGHTS.SIMILARITY_SCALE);
        expect(signal.evidence).toBe('1.000');
    });

    it('emits nothing when the candidate has no name at all', () => {
        const scorer = makeSimilarityScorer();
        const account: CanonicalAccount = { accountKey: 'gd', displayName: 'Georgi Dimitrov' };
        expect(scorer(account, employee('e1'), contextFor(account))).toEqual([]);
    });
});

describe('makeConventionBlocker', () => {
    it('accepts a parsed convention and reaches a Cyrillic employee from a romanised login', () => {
        const blocker = makeConventionBlocker(parseConvention('{f}{last}'), [cyrillic]);
        const account: CanonicalAccount = { accountKey: 'ipetrov' };
        expect(blocker(account, contextFor(account))).toEqual(['e-bg']);
    });

    it('indexes an employee once under a username two romanisations agree on', () => {
        // `{last}` ignores the given name, so (Иван, Petrov) and (Ivan, Petrov)
        // both generate `petrov` for the same employee.
        const blocker = makeConventionBlocker('{last}', [cyrillic]);
        const account: CanonicalAccount = { accountKey: 'petrov' };
        expect(blocker(account, contextFor(account))).toEqual(['e-bg']);
    });

    it('carries a middle name into the romanised forms', () => {
        // A source carrying middle names passes them on the record itself; the
        // middle part is used as stored, only given and family are romanised.
        const withMiddle: RosterEmployee & { middleNames: string[] } = {
            ...employee('e-mid', { givenName: 'Иван', familyName: 'Петров', fullName: 'Иван Петров' }),
            middleNames: ['Georgiev'],
        };
        const middleRoster: RosterEmployee[] = [withMiddle];
        const blocker = makeConventionBlocker('{f}{m}{last}', middleRoster);
        const account: CanonicalAccount = { accountKey: 'igpetrov' };
        expect(blocker(account, contextFor(account))).toEqual(['e-mid']);
    });

    it('skips an employee whose name cannot be split and still indexes the others', () => {
        const roster = [
            employee('e-three', { fullName: 'Maria del Carmen' }),
            employee('e-two', { fullName: 'Maria Petrova' }),
        ];
        const blocker = makeConventionBlocker('{f}{last}', roster);
        const account: CanonicalAccount = { accountKey: 'mpetrova' };
        expect(blocker(account, contextFor(account))).toEqual(['e-two']);
        const none: CanonicalAccount = { accountKey: 'mcarmen' };
        expect(blocker(none, contextFor(none))).toEqual([]);
    });

    it('returns nothing for an account key that cleans to empty', () => {
        const blocker = makeConventionBlocker('{f}{last}', [cyrillic]);
        const account: CanonicalAccount = { accountKey: '   ' };
        expect(blocker(account, contextFor(account))).toEqual([]);
    });

    it('strips a counter only when the template allows one', () => {
        const roster = [employee('e1', { fullName: 'Maria Petrova' })];
        const withCounter = makeConventionBlocker('{f}{last}{n?}', roster);
        const without = makeConventionBlocker('{f}{last}', roster);
        const account: CanonicalAccount = { accountKey: 'mpetrova2' };
        expect(withCounter(account, contextFor(account))).toEqual(['e1']);
        expect(without(account, contextFor(account))).toEqual([]);
    });

    it('returns nothing when a counter template meets a login with no counter and no match', () => {
        const blocker = makeConventionBlocker('{f}{last}{n?}', [employee('e1', { fullName: 'Maria Petrova' })]);
        const plain: CanonicalAccount = { accountKey: 'gdimitrov' };
        expect(blocker(plain, contextFor(plain))).toEqual([]);
        const counted: CanonicalAccount = { accountKey: 'gdimitrov7' };
        expect(blocker(counted, contextFor(counted))).toEqual([]);
    });
});

describe('makeFamilyNameBlocker', () => {
    it('finds a Cyrillic family name from a romanised display name', () => {
        const blocker = makeFamilyNameBlocker([cyrillic]);
        const account: CanonicalAccount = { accountKey: 'x1', displayName: 'Ivan Petrov' };
        expect(blocker(account, contextFor(account))).toEqual(['e-bg']);
    });
});
