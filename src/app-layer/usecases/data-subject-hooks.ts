/**
 * The modules that hold a kind of data subject of their own (F4): today CRM's
 * contacts. The dependency points from Platform to each module's declared
 * entry point (a SEAM in `eslint-rules/module-boundaries.js`).
 *
 * A function, because a module's use cases may import whoever imports this.
 */
import { crmDataSubjects } from '@/lib/modules/crm/data-subjects';

export const dataSubjectContactHook = () => crmDataSubjects;
