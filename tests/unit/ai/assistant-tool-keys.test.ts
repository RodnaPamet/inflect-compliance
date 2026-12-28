/** What a saved chat is held to: all its person could read in the product it read from, and nothing of another. */
import { everyKeyHeldBy, holdsNow, keysBehind } from '@/app-layer/ai/assistant/tool-keys';
import { MCP_MODULE_PERSON_TOOL_NAMES, MCP_MODULE_READ_TOOL_NAMES, MCP_READ_TOOL_NAMES } from '@/lib/mcp/tool-catalogue';
import { getPermissionsForRole, withHeldModules } from '@/lib/permissions';
import { makeRequestContext } from '../../helpers/make-context';

type Over = Record<string, Record<string, boolean>>;
/** As the request builder makes it: a module's keys are off where the workspace does not hold it. */
const person = (role: 'ADMIN' | 'EDITOR' | 'READER', held: ('CRM' | 'ERP' | 'PM')[] = [], over: Over = {}) =>
    makeRequestContext(role, { heldModules: held, appPermissions: withHeldModules({ ...getPermissionsForRole(role), ...over } as never, held, []) });
const opensFor = (then: ReturnType<typeof person>, tools: string[], now: ReturnType<typeof person>) => keysBehind(then, tools).every(holdsNow(now));

it.each([...MCP_READ_TOOL_NAMES, ...Object.values(MCP_MODULE_READ_TOOL_NAMES).flat(), ...Object.values(MCP_MODULE_PERSON_TOOL_NAMES).flat()])(
    '%s is known, and holds a chat to something',
    (name) => expect(keysBehind(person('ADMIN', ['CRM', 'ERP', 'PM'], { pm_pages: { view: true } }), [name])).not.toEqual([]),
);

it('opens while nothing was lost, whatever was gained', () => {
    expect(opensFor(person('EDITOR', ['CRM']), ['list_controls', 'crm_list_deals', 'list_tasks'], person('EDITOR', ['CRM']))).toBe(true);
    expect(opensFor(person('EDITOR'), ['list_controls', 'get_tenant_context'], person('ADMIN'))).toBe(true);
});

it.each([
    ['the audit rows an administrator was shown', ['get_tenant_context'], person('ADMIN'), person('EDITOR')],
    ['the text of a file', ['search_knowledge'], person('EDITOR'), person('EDITOR', [], { evidence: { ...getPermissionsForRole('EDITOR').evidence, download: false } })],
    ['invoices finance sees', ['crm_get_sales_metrics'], person('ADMIN', ['CRM']), person('EDITOR', ['CRM'])],
    ['a module that is gone', ['crm_list_deals'], person('EDITOR', ['CRM']), person('EDITOR')],
    ['its tasks', ['list_tasks'], person('EDITOR', ['CRM']), person('EDITOR')],
])('is closed to somebody who lost %s', (_what, tools, then, now) => {
    expect(opensFor(then, tools, then)).toBe(true);
    expect(opensFor(then, tools, now)).toBe(false);
});

it('the steps of a hire close with the right to see them, though the tasks of the module are still read', () => {
    const hr = { crm: {}, erp_accounting: { view: true }, erp_hr: { manage: true }, erp: { payroll_view: true } };
    const then = person('EDITOR', ['ERP'], hr);
    expect(keysBehind(then, ['list_tasks'])).toEqual(expect.arrayContaining(['tasks:ERP', 'tasks:ERP_HR', 'tasks:ERP_HR_RESTRICTED']));
    expect(opensFor(then, ['list_tasks'], person('EDITOR', ['ERP'], { ...hr, erp: { payroll_view: false } }))).toBe(false);
    expect(opensFor(then, ['list_tasks'], person('EDITOR', ['ERP'], { ...hr, erp_hr: { manage: false } }))).toBe(false);
});

it('what was read in one product is not held to another', () => {
    expect(opensFor(person('EDITOR', ['CRM', 'PM']), ['list_controls'], person('EDITOR'))).toBe(true);
    expect(opensFor(person('ADMIN', ['PM'], { pm_pages: { view: true } }), ['pm_get_page'], person('READER', ['PM'], { pm_pages: { view: true } }))).toBe(true);
    expect(keysBehind(person('ADMIN', ['CRM']), ['show_chart', 'offer_file'])).toEqual([]);
});

it('all somebody could have read is what they hold, and no more', () => {
    const ctx = person('EDITOR', ['CRM']);
    const all = everyKeyHeldBy(ctx);
    expect(all).toEqual(expect.arrayContaining(['controls.view', 'risks.view', 'crm.view', 'tasks:CRM', 'role:canWrite']));
    expect(all.filter((key) => key.startsWith('erp') || key === 'role:canAudit')).toEqual([]);
    expect(all.every(holdsNow(ctx))).toBe(true);
});
