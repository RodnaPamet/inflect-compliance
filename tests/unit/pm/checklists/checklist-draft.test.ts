/**
 * The checklist editor's draft (Islestone module A33c; Islestone's
 * `checklist-draft.test.ts`, same licensor): moves keep every section and
 * check and stay in bounds; a draft sent back keeps each key; a workspace
 * checklist names no signer, and a check that opens no item names no type.
 */
import { addCheck, addSection, draftOf, draftToInput, emptyDraft, moveCheck, moveSection, placeCheck, placeSection, positionOf, removeCheck, removeSection } from '@/components/pm/checklists/checklist-draft';
import type { ChecklistData } from '@/lib/pm/checklists/types';

const data: ChecklistData = {
    id: 'c1',
    projectId: 'p1',
    name: 'Handover',
    currentVersionNumber: 2,
    recipientListId: null,
    archived: false,
    createdByUserId: 'u',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    current: {
        number: 2,
        name: 'Handover',
        description: null,
        contentHash: 'a'.repeat(64),
        createdByUserId: 'u',
        createdAt: '2026-12-01T00:00:00.000Z',
        sections: [
            {
                sectionKey: 's1',
                title: 'Keys',
                signOffRequired: true,
                defaultSignerUserId: 'u2',
                checks: [
                    { checkKey: 'c1', title: 'Returned', guidance: null, evidenceRequired: false, failNeedsWorkItem: false, notApplicableAllowed: true, workItemTypeId: 't1' },
                    { checkKey: 'c2', title: 'Logged', guidance: 'In the book', evidenceRequired: true, failNeedsWorkItem: true, notApplicableAllowed: false, workItemTypeId: 't1' },
                ],
            },
            { sectionKey: 's2', title: 'Alarm', signOffRequired: false, defaultSignerUserId: null, checks: [{ checkKey: 'c3', title: 'Set', guidance: null, evidenceRequired: false, failNeedsWorkItem: false, notApplicableAllowed: true, workItemTypeId: null }] },
        ],
    },
};

describe('the checklist draft', () => {
    it('a new draft has one section of one check', () => {
        const d = emptyDraft();
        expect(d.sections).toHaveLength(1);
        expect(d.sections[0]!.checks).toHaveLength(1);
    });

    it('sends every key back, and names a signer only on a project checklist and a type only for a Fail that opens an item', () => {
        const input = draftToInput(draftOf(data), true);
        expect(input.sections.map((s) => s.sectionKey)).toEqual(['s1', 's2']);
        expect(input.sections[0]!.checks.map((c) => c.checkKey)).toEqual(['c1', 'c2']);
        expect(input.sections[0]!.defaultSignerUserId).toBe('u2');
        expect(input.sections[0]!.checks.map((c) => c.workItemTypeId)).toEqual([null, 't1']);
        expect(draftToInput(draftOf(data), false).sections[0]!.defaultSignerUserId).toBeNull();
    });

    it('moves keep every section and check, and a move past an end changes nothing', () => {
        const d = draftOf(data);
        const moved = moveSection(d, 0, 1);
        expect(moved.sections.map((s) => s.sectionKey)).toEqual(['s2', 's1']);
        expect(moveSection(d, 0, -1).sections.map((s) => s.sectionKey)).toEqual(['s1', 's2']);
        expect(moveCheck(d, 0, 0, 1).sections[0]!.checks.map((c) => c.checkKey)).toEqual(['c2', 'c1']);
        expect(moveCheck(d, 0, 1, 1).sections[0]!.checks.map((c) => c.checkKey)).toEqual(['c1', 'c2']);
    });

    it('adds and removes sections and checks; an added one has no key', () => {
        const d = draftOf(data);
        const more = addCheck(addSection(d), 0);
        expect(more.sections).toHaveLength(3);
        expect(more.sections[0]!.checks[2]!.checkKey).toBeUndefined();
        expect(removeSection(d, 0).sections.map((s) => s.sectionKey)).toEqual(['s2']);
        expect(removeCheck(d, 0, 0).sections[0]!.checks.map((c) => c.checkKey)).toEqual(['c2']);
    });
});

describe('placing a dragged row', () => {
    const draft = draftOf(data);
    const [s1, s2] = draft.sections as [(typeof draft.sections)[number], (typeof draft.sections)[number]];
    const [c1, c2] = s1.checks as [(typeof s1.checks)[number], (typeof s1.checks)[number]];
    const c3 = s2.checks[0]!;
    const keys = (d: typeof draft) => d.sections.map((s) => [s.sectionKey, s.checks.map((c) => c.checkKey)]);

    it('places a section before or after another, and changes nothing for itself or an unknown row', () => {
        expect(keys(placeSection(draft, s1.localId, s2.localId, 'bottom'))).toEqual([['s2', ['c3']], ['s1', ['c1', 'c2']]]);
        expect(keys(placeSection(draft, s2.localId, s1.localId, 'top'))).toEqual([['s2', ['c3']], ['s1', ['c1', 'c2']]]);
        expect(placeSection(draft, s1.localId, s1.localId, 'top')).toBe(draft);
        expect(placeSection(draft, 'nope', s1.localId, 'top')).toBe(draft);
        expect(placeSection(draft, s1.localId, 'nope', 'top')).toBe(draft);
    });

    it('places a check beside another in its section or in another, keeping its key', () => {
        expect(keys(placeCheck(draft, c2.localId, { checkId: c1.localId, edge: 'top' }))).toEqual([['s1', ['c2', 'c1']], ['s2', ['c3']]]);
        expect(keys(placeCheck(draft, c1.localId, { checkId: c3.localId, edge: 'bottom' }))).toEqual([['s1', ['c2']], ['s2', ['c3', 'c1']]]);
        expect(keys(placeCheck(draft, c1.localId, { checkId: c3.localId, edge: 'top' }))).toEqual([['s1', ['c2']], ['s2', ['c1', 'c3']]]);
    });

    it('places a check dropped on a section at its end', () => {
        expect(keys(placeCheck(draft, c1.localId, { sectionId: s2.localId }))).toEqual([['s1', ['c2']], ['s2', ['c3', 'c1']]]);
        expect(keys(placeCheck(draft, c1.localId, { sectionId: s1.localId }))).toEqual([['s1', ['c2', 'c1']], ['s2', ['c3']]]);
    });

    it('never loses or doubles a check, whatever is dropped where', () => {
        const all = [c1, c2, c3];
        const placed = all.flatMap((moving) =>
            all.flatMap((target) => (['top', 'bottom'] as const).map((edge) => placeCheck(draft, moving.localId, { checkId: target.localId, edge }))),
        );
        const wrong = placed.filter((d) => d.sections.flatMap((x) => x.checks.map((c) => c.checkKey)).sort().join() !== 'c1,c2,c3');
        expect(placed).toHaveLength(18);
        expect(wrong).toEqual([]);
        expect(placeCheck(draft, 'nope', { sectionId: s1.localId })).toBe(draft);
        expect(placeCheck(draft, c1.localId, { sectionId: 'nope' })).toBe(draft);
        expect(placeCheck(draft, c1.localId, { checkId: c1.localId, edge: 'top' })).toBe(draft);
    });

    it('says where a row stands, for the live region', () => {
        expect(positionOf(draft, 'section', s2.localId)).toEqual({ position: 2, count: 2 });
        expect(positionOf(draft, 'check', c2.localId)).toEqual({ position: 2, count: 2 });
        expect(positionOf(draft, 'check', 'nope')).toBeNull();
    });
});
