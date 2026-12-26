/**
 * Run `act` as a later release would, with `moduleId` on the list of modules a
 * subscription governs (`COMMERCIALLY_GOVERNED_MODULES`). The list is one array
 * that every reader asks, so the real readers answer as they would on the day
 * the module is put on it. The list is as it was afterwards, also when `act`
 * throws. A module that is on the list already is judged as it stands.
 */
import { COMMERCIALLY_GOVERNED_MODULES } from '@/lib/billing/module-plans';
import type { GrantedModuleId } from '@/lib/modules/gate';

export async function withModuleOnSale<T>(moduleId: GrantedModuleId, act: () => T | Promise<T>): Promise<T> {
    const list = COMMERCIALLY_GOVERNED_MODULES as GrantedModuleId[];
    if (list.includes(moduleId)) return act();
    list.push(moduleId);
    try {
        return await act();
    } finally {
        list.splice(list.lastIndexOf(moduleId), 1);
    }
}
