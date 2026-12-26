/**
 * How a module tells the Platform which of its records a person may not see
 * (Islestone module 8.4c), apart from the registry that loads each module's
 * answer (`./record-scopes.ts`).
 *
 * The Platform keeps two things about a module's records that people read outside
 * the module: what an agent proposed, and the run of an agent the module asked for.
 * Each names the SCOPE its record is in, an id that means something to the module
 * alone (PM: the project). A module that can close a scope to some of its people
 * answers here, and the Platform leaves out what is in a closed one
 * (`src/app-layer/usecases/module-record-visibility.ts`).
 */
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';

/** What a proposal is about: the module's record, if there is one yet, and the scope it is in now. */
export interface ModuleRecordPlace {
    readonly recordId: string | null;
    /** NULL: the module cannot say. Once a scope is closed, only those who see every one are shown it. */
    readonly moduleScopeId: string | null;
}

export interface ModuleRecordScopes {
    /**
     * The scopes this caller may not see. Empty while everybody of the module sees
     * all of them, and then the Platform reads as if the module had none.
     *
     * Asked of whoever reads, also of one who holds no role in the module: to them
     * every closed scope is one they may not see. What else they may read of the
     * module is not said here.
     */
    hiddenFrom(db: PrismaTx, ctx: RequestContext): Promise<ReadonlySet<string>>;
    /**
     * Where a proposal of the module belongs, from its stored payload. Called in the
     * transaction that writes the proposal, and the record is held there until it
     * commits: a move of it at that moment is either read here or finds the proposal.
     */
    placeOf(db: PrismaTx, ctx: RequestContext, stored: Readonly<Record<string, unknown>>): Promise<ModuleRecordPlace>;
}
