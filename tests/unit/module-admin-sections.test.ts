/**
 * The admin landing's module sections (Inflect Business P04.2c, U24): a
 * module's links appear only where the workspace holds the module and the
 * person holds the key its section's routes take.
 */
import { moduleAdminSections } from '@/lib/modules/admin-sections';

const all = () => true;
const none = () => false;

describe('moduleAdminSections', () => {
    it('offers CRM pipeline stages, products, quote settings, the order policy and mailbox and calendar connections to a holder of crm.team_manage in a workspace holding CRM', () => {
        const keys: string[] = [];
        const sections = moduleAdminSections(['CRM'], (key) => {
            keys.push(key);
            return key === 'crm.team_manage';
        });
        expect(sections).toEqual([
            {
                module: 'CRM',
                items: [
                    { href: 'admin/crm', labelKey: 'crm.settings.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/products', labelKey: 'crm.settings.products.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/quote-settings', labelKey: 'crm.settings.quoteSettings.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/order-settings', labelKey: 'crm.settings.orderSettings.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/stock', labelKey: 'crm.settings.stock.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/delivery-notes', labelKey: 'crm.settings.deliveryNotes.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/channels', labelKey: 'crm.settings.channels.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/booking-schedules', labelKey: 'crm.settings.bookingSchedules.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/automation-rules', labelKey: 'crm.settings.automation.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/rule-templates', labelKey: 'crm.settings.templates.navLabel', permission: 'crm.team_manage' },
                    { href: 'admin/crm/record-handover', labelKey: 'crm.settings.recordHandover.navLabel', permission: 'crm.team_manage' },
                ],
            },
        ]);
        // Each entry asks its own key, so a later section behind another key is read as written.
        expect(keys).toEqual(['crm.team_manage', 'crm.team_manage', 'crm.team_manage', 'crm.team_manage', 'crm.team_manage', 'crm.team_manage', 'crm.finance_review', 'crm.team_manage', 'crm.team_manage', 'crm.team_manage', 'crm.team_manage', 'crm.team_manage']);
    });

    it('offers the accounting connections to a holder of crm.finance_review alone (P07.2b)', () => {
        expect(moduleAdminSections(['CRM'], (key) => key === 'crm.finance_review')).toEqual([
            {
                module: 'CRM',
                items: [{ href: 'admin/crm/accounting', labelKey: 'crm.settings.accounting.navLabel', permission: 'crm.finance_review' }],
            },
        ]);
    });

    it('offers nothing without the key', () => {
        expect(moduleAdminSections(['CRM'], none)).toEqual([]);
    });

    it('offers nothing of a module the workspace does not hold, whatever keys are held', () => {
        expect(moduleAdminSections([], all)).toEqual([]);
        expect(moduleAdminSections(undefined, all)).toEqual([]);
        expect(moduleAdminSections(null, all)).toEqual([]);
    });

    it('offers ERP\'s correction approval to a holder of the approver\'s key alone (P16.H)', () => {
        expect(moduleAdminSections(['ERP'], (key) => key === 'erp_accounting.accounting_approve')).toEqual([
            { module: 'ERP', items: [{ href: 'admin/erp', labelKey: 'erp.settings.navLabel', permission: 'erp_accounting.accounting_approve' }] },
        ]);
        expect(moduleAdminSections(['ERP'], none)).toEqual([]);
    });
});
