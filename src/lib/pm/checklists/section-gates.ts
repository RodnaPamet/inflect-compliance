/**
 * Which sections of a record are open (Islestone module A33b; Islestone's
 * `src/lib/checklists/section-gates.ts`, sub-phase 4.5b, same licensor; its owner
 * decisions 470 to 472). Pure and client-safe: the
 * usecases, the read model and the view ask this one module, and the trigger
 * `check_result_frozen` holds the same rule in the database.
 *
 * - A section with a live, signed sign-off is **signed**: its results and
 *   evidence never change again.
 * - Otherwise a section **waits** while any section before it has a live,
 *   unsigned sign-off (the first such is the one it waits for). A move that
 *   withdrew a sign-off makes the sections after it wait again; what they
 *   already hold stays, read-only, until it is signed.
 * - Otherwise it is **open**.
 */
import type { SectionState } from './record-types';

export interface GateSection {
    id: string;
    /** The section's place in its version. */
    position: number;
    /** Its live sign-off row, when the section needs one. */
    signOff: { signed: boolean } | null;
}

export interface SectionGate {
    state: SectionState;
    /** The section whose sign-off it waits for, when `waiting`. */
    waitsForSectionId: string | null;
}

/** Each section's gate, by id. */
export function sectionGates(sections: readonly GateSection[]): Map<string, SectionGate> {
    const ordered = [...sections].sort((a, b) => a.position - b.position);
    const out = new Map<string, SectionGate>();
    let waitsFor: string | null = null;
    for (const s of ordered) {
        if (s.signOff?.signed) out.set(s.id, { state: 'signed', waitsForSectionId: null });
        else if (waitsFor !== null) out.set(s.id, { state: 'waiting', waitsForSectionId: waitsFor });
        else out.set(s.id, { state: 'open', waitsForSectionId: null });
        if (waitsFor === null && s.signOff && !s.signOff.signed) waitsFor = s.id;
    }
    return out;
}
