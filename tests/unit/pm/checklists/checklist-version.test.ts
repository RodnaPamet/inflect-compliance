/**
 * Planning a checklist version (Islestone module A33a; its decision 468): keys kept or
 * minted, never invented or repeated; zero is never complete; positions in order;
 * the version's hash changes with any value and the section's hash ignores its
 * suggested signer and its checks' failure item types. Islestone's
 * `tests/unit/checklists/checklist-version.test.ts` (4.5a), same licensor.
 */
import fc from 'fast-check';

import { planChecklistVersion, type PreviousKeys } from '@/app-layer/domain/pm/checklist-version';
import type { ChecklistContentInput } from '@/lib/pm/checklists/types';

type Input = ChecklistContentInput & { description: string | null };

function minter() {
    let n = 0;
    return () => `k${++n}`;
}

const base: Input = {
    name: 'Opening',
    description: null,
    sections: [
        { title: 'Outside', checks: [{ title: 'Gate' }, { title: 'Lights' }] },
        { title: 'Inside', signOffRequired: true, checks: [{ title: 'Alarm' }] },
    ],
};

const reasonOf = (fn: () => unknown) => {
    try {
        fn();
    } catch (err) {
        return (err as { details?: { reason?: string } }).details?.reason;
    }
    return undefined;
};

describe('planChecklistVersion', () => {
    it('mints a key for every new section and check, and numbers positions across the version', () => {
        const plan = planChecklistVersion(base, null, minter());
        expect(plan.sections.map((s) => [s.sectionKey, s.position])).toEqual([
            ['k1', 0],
            ['k4', 1],
        ]);
        expect(plan.sections.flatMap((s) => s.checks.map((c) => [c.checkKey, c.position]))).toEqual([
            ['k2', 0],
            ['k3', 1],
            ['k5', 2],
        ]);
        expect(plan.contentHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it('keeps the keys a save names, including a check moved to another section', () => {
        const first = planChecklistVersion(base, null, minter());
        const previous: PreviousKeys = {
            sectionKeys: new Set(first.sections.map((s) => s.sectionKey)),
            checkKeys: new Set(first.sections.flatMap((s) => s.checks.map((c) => c.checkKey))),
        };
        const moved: Input = {
            ...base,
            sections: [
                { sectionKey: 'k1', title: 'Outside', checks: [{ checkKey: 'k2', title: 'Gate' }] },
                { sectionKey: 'k4', title: 'Inside', checks: [{ checkKey: 'k3', title: 'Lights' }, { checkKey: 'k5', title: 'Alarm' }, { title: 'New' }] },
            ],
        };
        const plan = planChecklistVersion(moved, previous, minter());
        const keys = plan.sections[1]!.checks.map((c) => c.checkKey);
        expect(keys.slice(0, 2)).toEqual(['k3', 'k5']);
        // The new check's key is fresh: never one of the replaced version's checks.
        expect(previous.checkKeys.has(keys[2]!)).toBe(false);
    });

    it('refuses a key the replaced version did not hold, a key named twice, and any key on a first version', () => {
        const previous: PreviousKeys = { sectionKeys: new Set(['s']), checkKeys: new Set(['c']) };
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: [{ sectionKey: 'other', title: 'A', checks: [{ title: 'x' }] }] }, previous, minter()))).toBe('CHECKLIST_KEY_UNKNOWN');
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: [{ title: 'A', checks: [{ checkKey: 's', title: 'x' }] }] }, previous, minter()))).toBe('CHECKLIST_KEY_UNKNOWN');
        expect(
            reasonOf(() => planChecklistVersion({ ...base, sections: [{ title: 'A', checks: [{ checkKey: 'c', title: 'x' }, { checkKey: 'c', title: 'y' }] }] }, previous, minter())),
        ).toBe('CHECKLIST_KEY_REPEATED');
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: [{ sectionKey: 's', title: 'A', checks: [{ title: 'x' }] }] }, null, minter()))).toBe('CHECKLIST_KEY_UNKNOWN');
    });

    it('zero is never complete: no checks, or a section without one, is refused', () => {
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: [] }, null, minter()))).toBe('CHECKLIST_EMPTY');
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: [{ title: 'A', checks: [{ title: 'x' }] }, { title: 'B', checks: [] }] }, null, minter()))).toBe('SECTION_EMPTY');
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: [{ title: '', checks: [{ title: 'x' }] }] }, null, minter()))).toBe('SECTION_TITLE_REQUIRED');
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: [{ title: 'A', checks: [{ title: '' }] }] }, null, minter()))).toBe('CHECK_TITLE_REQUIRED');
    });

    it('refuses more than 30 sections or 300 checks, and a signer without a sign-off', () => {
        const many = Array.from({ length: 31 }, (_, i) => ({ title: `S${i}`, checks: [{ title: 'x' }] }));
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: many }, null, minter()))).toBe('CHECKLIST_TOO_LARGE');
        const big = [{ title: 'S', checks: Array.from({ length: 301 }, (_, i) => ({ title: `c${i}` })) }];
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: big }, null, minter()))).toBe('CHECKLIST_TOO_LARGE');
        expect(reasonOf(() => planChecklistVersion({ ...base, sections: [{ title: 'A', defaultSignerUserId: 'u', checks: [{ title: 'x' }] }] }, null, minter()))).toBe('SIGNER_WITHOUT_SIGN_OFF');
    });

    it("a section's hash ignores its suggested signer and its checks' failure types; the version's does not", () => {
        const a = planChecklistVersion({ ...base, sections: [{ title: 'A', signOffRequired: true, checks: [{ title: 'x', failNeedsWorkItem: true }] }] }, null, minter());
        const b = planChecklistVersion(
            { ...base, sections: [{ title: 'A', signOffRequired: true, defaultSignerUserId: 'u1', checks: [{ title: 'x', failNeedsWorkItem: true, workItemTypeId: 't1' }] }] },
            null,
            minter(),
        );
        expect(b.sections[0]!.contentHash).toBe(a.sections[0]!.contentHash);
        expect(b.contentHash).not.toBe(a.contentHash);
    });

    it('property: the same content plans the same hash, and changing one check title changes it', () => {
        fc.assert(
            fc.property(fc.array(fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim() !== ''), { minLength: 1, maxLength: 10 }), fc.nat(), (titles, pick) => {
                const input: Input = { name: 'P', description: null, sections: [{ title: 'S', checks: titles.map((title) => ({ title })) }] };
                const one = planChecklistVersion(input, null, minter());
                const two = planChecklistVersion(input, null, minter());
                expect(two.contentHash).toBe(one.contentHash);
                const i = pick % titles.length;
                const changed: Input = { ...input, sections: [{ title: 'S', checks: titles.map((title, j) => ({ title: j === i ? `${title}!` : title })) }] };
                expect(planChecklistVersion(changed, null, minter()).contentHash).not.toBe(one.contentHash);
            }),
        );
    });
});
