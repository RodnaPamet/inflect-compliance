/**
 * The module event contract registry (Inflect Business, microservice enabler
 * E1; D16 in `docs/inflect-business/module-contracts.md`).
 *
 * One list per granted module, each the module's own declaration
 * (`src/lib/modules/<m>/events.ts`, imported here through a seam in
 * `eslint-rules/module-boundaries.js`). Three readers, and no other:
 *
 *   - `appendModuleEvent` resolves the contract of every event it writes and
 *     refuses one no contract declares, so the outbox only ever holds events
 *     somebody published a contract for;
 *   - `module-outbox-dispatch` publishes a row only when this build knows its
 *     contract at its version or above, and leaves the rest for a build that
 *     does (a rolling deploy's newer worker);
 *   - `moduleEventsAsyncApi` builds the published document.
 *
 * Kept out of the module manifests on purpose: the manifests are read in the
 * browser (the switcher, the rails), and contracts are server data.
 */
import { CRM_EVENT_CONTRACTS } from './crm/events';
import { ERP_EVENT_CONTRACTS } from './erp/events';
import type { GrantedModuleId } from './gate';
import type { ModuleEventContract } from './event-contract-types';

export const MODULE_EVENT_CONTRACTS: Readonly<Record<GrantedModuleId, readonly ModuleEventContract[]>> = {
    CRM: CRM_EVENT_CONTRACTS,
    ERP: ERP_EVENT_CONTRACTS,
    PM: [],
};

export interface RegisteredModuleEventContract extends ModuleEventContract {
    readonly module: GrantedModuleId;
}

/** Every contract, module by module in a fixed order, each list as declared. */
export function moduleEventContracts(): readonly RegisteredModuleEventContract[] {
    return (Object.keys(MODULE_EVENT_CONTRACTS) as GrantedModuleId[])
        .sort()
        .flatMap((module) => MODULE_EVENT_CONTRACTS[module].map((c) => ({ ...c, module })));
}

/**
 * The contract of the event a module writes for `consumer` about a row of
 * `entityType`, or `null` when none declares it. A pair is declared at most
 * once (the contract test holds it).
 */
export function moduleEventContractFor(
    module: GrantedModuleId,
    consumer: string,
    entityType: string,
): ModuleEventContract | null {
    return (
        MODULE_EVENT_CONTRACTS[module].find((c) => c.consumer === consumer && c.entityTypes.includes(entityType)) ?? null
    );
}
