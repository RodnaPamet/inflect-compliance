/**
 * Inflect Business P05.1a — who may read a module's tasks.
 *
 * `runInTenantContext` binds as `app.held_modules` the modules a request may
 * READ, not the modules its workspace holds: the task engine's row policy
 * `module_visibility` then hides a module's tasks from somebody without the
 * module's read key. These cases hold the pure rule; the database half is in
 * tests/integration/task-module-visibility.test.ts.
 */
import { modulesReadableBy, MODULE_ROW_READ_KEYS, GRANTED_MODULES } from '@/lib/modules/gate';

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
        expect(modulesReadableBy(['ERP'], { crm: { view: true } })).toEqual([]);
    });

    it('reads ERP with either desk’s view key, and not without one', () => {
        expect(modulesReadableBy(['ERP'], { erp_accounting: { view: true } })).toEqual(['ERP']);
        expect(modulesReadableBy(['ERP'], { erp_inventory: { view: true } })).toEqual(['ERP']);
        expect(modulesReadableBy(['ERP'], { erp_accounting: { view: false }, erp_inventory: { view: true } })).toEqual(['ERP']);
        expect(modulesReadableBy(['ERP'], {})).toEqual([]);
        expect(modulesReadableBy(['ERP'], { erp: { payroll_view: true } })).toEqual([]);
        expect(modulesReadableBy(['ERP'], { erp_inventory: { view: 1 } })).toEqual([]);
    });

    it('a write-only ERP key sees the rows it may write', () => {
        expect(modulesReadableBy(['ERP'], { erp_accounting: { records_manage: true } })).toEqual(['ERP']);
        expect(modulesReadableBy(['ERP'], { erp_inventory: { warehouse: true } })).toEqual(['ERP']);
    });

    it('reads ERP for the person who works the employment steps, and not for a leave reader', () => {
        expect(modulesReadableBy(['ERP'], { erp_hr: { manage: true } })).toEqual(['ERP']);
        expect(modulesReadableBy(['ERP'], { erp_hr: { manage: false, team_view: true } })).toEqual([]);
    });

    it('somebody who only manages employment reads ERP rows: the steps of a hire are theirs', () => {
        expect(modulesReadableBy(['ERP'], { erp_hr: { manage: true } })).toEqual(['ERP']);
        expect(modulesReadableBy(['ERP'], { erp_hr: { manage: false, team_view: true } })).toEqual([]);
    });

    it('a module with no read key (PM) is readable where held', () => {
        expect(MODULE_ROW_READ_KEYS.PM).toEqual([]);
        expect(modulesReadableBy(['PM'], {})).toEqual(['PM']);
        expect(modulesReadableBy(['CRM', 'PM'], { crm: { view: false } })).toEqual(['PM']);
    });

    it('ignores an unknown module name and returns the canonical order', () => {
        expect(modulesReadableBy(['ERP', 'HR', 'CRM'], { crm: { view: true }, erp_accounting: { view: true } })).toEqual(['CRM', 'ERP']);
    });

    it('names its read keys, or none, for every module', () => {
        expect(Object.keys(MODULE_ROW_READ_KEYS).sort()).toEqual([...GRANTED_MODULES].sort());
    });
});
