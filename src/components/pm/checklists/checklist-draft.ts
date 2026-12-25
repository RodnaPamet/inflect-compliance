/**
 * The checklist editor's draft (Islestone module A33c; Islestone's
 * `checklist-draft.ts`, sub-phases 4.5a and 4.5b, same licensor): pure, client-safe.
 * A draft holds each section's and check's key from the version it was opened on, so a
 * save sends it back and "the same check" survives an edit or a move; one added here
 * has no key, and the server mints it. The server re-checks every rule
 * (`planChecklistVersion`); nothing here is the only check.
 */
import type { ChecklistContentInput, ChecklistData } from '@/lib/pm/checklists/types';

export interface CheckDraft {
    localId: string;
    checkKey?: string;
    title: string;
    guidance: string;
    evidenceRequired: boolean;
    failNeedsWorkItem: boolean;
    notApplicableAllowed: boolean;
    workItemTypeId: string | null;
}

export interface SectionDraft {
    localId: string;
    sectionKey?: string;
    title: string;
    signOffRequired: boolean;
    defaultSignerUserId: string | null;
    checks: CheckDraft[];
}

export interface ChecklistDraft {
    name: string;
    description: string;
    recipientListId: string | null;
    sections: SectionDraft[];
}

let nextLocal = 0;
const localId = () => `draft-${++nextLocal}`;

export function newCheck(): CheckDraft {
    return { localId: localId(), title: '', guidance: '', evidenceRequired: false, failNeedsWorkItem: false, notApplicableAllowed: true, workItemTypeId: null };
}

export function newSection(): SectionDraft {
    return { localId: localId(), title: '', signOffRequired: false, defaultSignerUserId: null, checks: [newCheck()] };
}

/** A new checklist: one section of one check, as zero is never complete. */
export function emptyDraft(): ChecklistDraft {
    return { name: '', description: '', recipientListId: null, sections: [newSection()] };
}

/** A checklist's current version, as the editor holds it. */
export function draftOf(c: ChecklistData): ChecklistDraft {
    return {
        name: c.current.name,
        description: c.current.description ?? '',
        recipientListId: c.recipientListId,
        sections: c.current.sections.map((s) => ({
            localId: localId(),
            sectionKey: s.sectionKey,
            title: s.title,
            signOffRequired: s.signOffRequired,
            defaultSignerUserId: s.defaultSignerUserId,
            checks: s.checks.map((k) => ({
                localId: localId(),
                checkKey: k.checkKey,
                title: k.title,
                guidance: k.guidance ?? '',
                evidenceRequired: k.evidenceRequired,
                failNeedsWorkItem: k.failNeedsWorkItem,
                notApplicableAllowed: k.notApplicableAllowed,
                workItemTypeId: k.workItemTypeId,
            })),
        })),
    };
}

/** What a save sends: the whole checklist, keys kept. A workspace checklist names no signer. */
export function draftToInput(d: ChecklistDraft, isProjectChecklist: boolean): ChecklistContentInput {
    return {
        name: d.name,
        description: d.description.trim() === '' ? null : d.description,
        recipientListId: d.recipientListId,
        sections: d.sections.map((s) => ({
            ...(s.sectionKey ? { sectionKey: s.sectionKey } : {}),
            title: s.title,
            signOffRequired: s.signOffRequired,
            defaultSignerUserId: isProjectChecklist && s.signOffRequired ? s.defaultSignerUserId : null,
            checks: s.checks.map((k) => ({
                ...(k.checkKey ? { checkKey: k.checkKey } : {}),
                title: k.title,
                guidance: k.guidance.trim() === '' ? null : k.guidance,
                evidenceRequired: k.evidenceRequired,
                failNeedsWorkItem: k.failNeedsWorkItem,
                notApplicableAllowed: k.notApplicableAllowed,
                workItemTypeId: k.failNeedsWorkItem ? k.workItemTypeId : null,
            })),
        })),
    };
}

function swap<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
    const target = index + by;
    if (index < 0 || index >= list.length || target < 0 || target >= list.length) return [...list];
    const out = [...list];
    [out[index], out[target]] = [out[target]!, out[index]!];
    return out;
}

export function moveSection(d: ChecklistDraft, index: number, by: -1 | 1): ChecklistDraft {
    return { ...d, sections: swap(d.sections, index, by) };
}

export function moveCheck(d: ChecklistDraft, sectionIndex: number, index: number, by: -1 | 1): ChecklistDraft {
    return { ...d, sections: d.sections.map((s, i) => (i === sectionIndex ? { ...s, checks: swap(s.checks, index, by) } : s)) };
}

export function addSection(d: ChecklistDraft): ChecklistDraft {
    return { ...d, sections: [...d.sections, newSection()] };
}

export function addCheck(d: ChecklistDraft, sectionIndex: number): ChecklistDraft {
    return { ...d, sections: d.sections.map((s, i) => (i === sectionIndex ? { ...s, checks: [...s.checks, newCheck()] } : s)) };
}

export function removeSection(d: ChecklistDraft, index: number): ChecklistDraft {
    return { ...d, sections: d.sections.filter((_, i) => i !== index) };
}

export function removeCheck(d: ChecklistDraft, sectionIndex: number, index: number): ChecklistDraft {
    return { ...d, sections: d.sections.map((s, i) => (i === sectionIndex ? { ...s, checks: s.checks.filter((_, j) => j !== index) } : s)) };
}

// ─── Drag to reorder ───────────────────────────────────────────────────────

/** Where a dragged row lands against its target: before it or after it. */
export type DropEdge = 'top' | 'bottom';

/** Move the section `fromId` before or after the section `toId`. Unknown ids, or itself, change nothing. */
export function placeSection(d: ChecklistDraft, fromId: string, toId: string, edge: DropEdge): ChecklistDraft {
    if (fromId === toId) return d;
    const moving = d.sections.find((s) => s.localId === fromId);
    if (!moving || !d.sections.some((s) => s.localId === toId)) return d;
    const rest = d.sections.filter((s) => s.localId !== fromId);
    const at = rest.findIndex((s) => s.localId === toId) + (edge === 'bottom' ? 1 : 0);
    return { ...d, sections: [...rest.slice(0, at), moving, ...rest.slice(at)] };
}

/**
 * Move the check `checkId` before or after the check `target.checkId`, or to
 * the end of the section `target.sectionId` (a drop on a section itself). The
 * check keeps its key, so it stays "the same check" in another section.
 * Unknown ids, or itself, change nothing.
 */
export function placeCheck(d: ChecklistDraft, checkId: string, target: { checkId: string; edge: DropEdge } | { sectionId: string }): ChecklistDraft {
    if ('checkId' in target && target.checkId === checkId) return d;
    const moving = d.sections.flatMap((s) => s.checks).find((c) => c.localId === checkId);
    if (!moving) return d;
    const known = 'checkId' in target ? d.sections.some((s) => s.checks.some((c) => c.localId === target.checkId)) : d.sections.some((s) => s.localId === target.sectionId);
    if (!known) return d;
    return {
        ...d,
        sections: d.sections.map((s) => {
            const rest = s.checks.filter((c) => c.localId !== checkId);
            if ('sectionId' in target) return { ...s, checks: s.localId === target.sectionId ? [...rest, moving] : rest };
            const at = rest.findIndex((c) => c.localId === target.checkId);
            if (at === -1) return { ...s, checks: rest };
            const index = at + (target.edge === 'bottom' ? 1 : 0);
            return { ...s, checks: [...rest.slice(0, index), moving, ...rest.slice(index)] };
        }),
    };
}

/** A row's place after a move, for the live region: its 1-based position and how many rows share its list. */
export function positionOf(d: ChecklistDraft, kind: 'section' | 'check', localId: string): { position: number; count: number } | null {
    if (kind === 'section') {
        const i = d.sections.findIndex((s) => s.localId === localId);
        return i === -1 ? null : { position: i + 1, count: d.sections.length };
    }
    for (const s of d.sections) {
        const i = s.checks.findIndex((c) => c.localId === localId);
        if (i !== -1) return { position: i + 1, count: s.checks.length };
    }
    return null;
}
