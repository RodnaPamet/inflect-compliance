/**
 * The Bulgarian of every error sentence, one file per area of the product.
 *
 * One file for all of them stood in the way of parallel work: its sentences are
 * sorted, so two pull requests of two areas often wrote at the same line (#6712).
 * Which file a sentence belongs in: `scripts/error-i18n/areas.ts`.
 */
import audit from './audit.json';
import crm from './crm.json';
import erp from './erp.json';
import platform from './platform.json';
import pm from './pm.json';

export const BG_ERROR_SENTENCES: Readonly<Record<string, string>> = { ...platform, ...audit, ...crm, ...erp, ...pm };
