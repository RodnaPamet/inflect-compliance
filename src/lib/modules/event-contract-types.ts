/**
 * The shape of a module's published event contract (Inflect Business,
 * microservice enabler E1; `docs/inflect-business/module-contracts.md`, D16).
 *
 * A module event (`appendModuleEvent`) carries identifiers only: the module,
 * the job that consumes it, a model name and a row id. A contract names what
 * happened, at a version, so that the queue job a module runs in process today
 * is also a message another process could consume tomorrow, by name, without
 * reading the module's code. The published document is
 * `docs/inflect-business/module-events.asyncapi.json` (AsyncAPI 3.0), built
 * from these declarations and held equal to them by
 * `tests/unit/module-event-contracts.test.ts`.
 *
 * Pure: no import beyond types.
 */

export interface ModuleEventContract {
    /**
     * What happened, dotted and lower-case, led by the module's root:
     * `crm.deal.stage_changed`. Never reused for another meaning.
     */
    readonly name: string;
    /**
     * Raised whenever what a consumer may rely on changes (a new entity type,
     * a new meaning); never lowered. A worker that knows a lower version
     * leaves a row of a higher one for a worker that knows it.
     */
    readonly version: number;
    /** The module job that consumes it: one of the module's manifest `jobs`. */
    readonly consumer: string;
    /** The module's own models an event may name by id. */
    readonly entityTypes: readonly string[];
    /** One sentence: what happened, for the published document. */
    readonly summary: string;
}
