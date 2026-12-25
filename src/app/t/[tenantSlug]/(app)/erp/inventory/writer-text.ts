/** Words about a warehouse's stock keeper (Inflect Business P25.2c). */
import type { ErpTranslate } from '../_shared/use-erp-ui';

/** Who keeps a warehouse's stock, in words. */
export function writerText(t: ErpTranslate, authority: { writer: string; externalSystem: string | null } | null): string {
    if (!authority) return t('erp.inventory.writerNone');
    if (authority.writer === 'ERP') return t('erp.inventory.writerErp');
    return authority.externalSystem ? t('erp.inventory.writerExternalNamed', { system: authority.externalSystem }) : t('erp.inventory.writerExternal');
}
