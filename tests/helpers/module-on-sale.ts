/**
 * Run `act` as a later release would, with `moduleId` on sale: on the list of
 * modules a subscription governs (`COMMERCIALLY_GOVERNED_MODULES`), and the
 * offers that cover it on the list of offers that are sold (`SOLD_OFFERS`). The
 * two move together in one change, and each is one array that every reader asks,
 * so the real readers answer as they would on the day the module is put on them.
 * What was built from a list when it loaded (the body schema of a route) is not
 * moved. The lists are as they were afterwards, also when `act` throws. A module
 * that is on sale already is judged as it stands.
 */
import { COMMERCIALLY_GOVERNED_MODULES, SOLD_OFFERS, offersCovering, type ModuleOfferId } from '@/lib/billing/module-plans';
import type { GrantedModuleId } from '@/lib/modules/gate';

export async function withModuleOnSale<T>(moduleId: GrantedModuleId, act: () => T | Promise<T>): Promise<T> {
    const governed = COMMERCIALLY_GOVERNED_MODULES as GrantedModuleId[];
    if (governed.includes(moduleId)) return act();
    const sold = SOLD_OFFERS as unknown as ModuleOfferId[];
    const added = offersCovering(moduleId).filter((o) => !sold.includes(o));
    governed.push(moduleId);
    sold.push(...added);
    try {
        return await act();
    } finally {
        governed.splice(governed.lastIndexOf(moduleId), 1);
        for (const offer of added) sold.splice(sold.lastIndexOf(offer), 1);
    }
}
