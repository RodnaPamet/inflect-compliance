/**
 * Inflect Business P05.1a — who may read a module's tasks.
 *
 * `runInTenantContext` binds as `app.held_modules` the modules a request may
 * READ, not the modules its workspace holds: the task engine's row policy
 * `module_visibility` then hides a module's tasks from somebody without the
 * module's read key. These cases hold the pure rule; the database half is in
 * tests/integration/task-module-visibility.test.ts.
 */
import { modulesReadableBy, MODULE_TASK_READ_KEY, GRANTED_MODULES } from '@/lib/modules/gate';

describe('modulesReadableBy', () => {
    it('reads CRM only with crm.view held exactly true', () => {
        expect(modulesReadableBy(['CRM'], { crm: { view: true } })).toEqual(['CRM']);
        expect(modulesReadableBy(['CRM'], { crm: { view: false } })).toEqual([]);
        expect(modulesReadableBy(['CRM'], { crm: { view: 'true' } })).toEqual([]);
        expect(modulesReadableBy(['CRM'], { crm: {} })).toEqual([]);
    });

    it('fails closed: no permission set, or no CRM domain, reads no CRM task', () => {
        expect(modulesReadableBy(['CRM'], null)).toEqual([]);
        expect(modulesReadableBy(['CRM'], undefined)).toEqual([]);
        expect(modulesReadableBy(['CRM'], {})).toEqual([]);
    });

    it('never reads a module the workspace does not hold, whatever the keys', () => {
        expect(modulesReadableBy([], { crm: { view: true } })).toEqual([]);
        expect(modulesReadableBy(null, { crm: { view: true } })).toEqual([]);
        expect(modulesReadableBy(['ERP'], { crm: { view: true } })).toEqual(['ERP']);
    });

    it('a module with no read key yet (ERP) is readable where held', () => {
        expect(MODULE_TASK_READ_KEY.ERP).toBeNull();
        expect(modulesReadableBy(['ERP'], {})).toEqual(['ERP']);
        expect(modulesReadableBy(['CRM', 'ERP'], { crm: { view: false } })).toEqual(['ERP']);
    });

    it('ignores an unknown module name and returns the canonical order', () => {
        expect(modulesReadableBy(['ERP', 'HR', 'CRM'], { crm: { view: true } })).toEqual(['CRM', 'ERP']);
    });

    it('names a read key, or null, for every module', () => {
        expect(Object.keys(MODULE_TASK_READ_KEY).sort()).toEqual([...GRANTED_MODULES].sort());
    });
});
