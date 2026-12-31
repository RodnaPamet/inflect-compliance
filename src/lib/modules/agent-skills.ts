/**
 * Where a module's agent skills live (Islestone module 6.6e; U25).
 *
 * A granted module declares a skill by putting its directory into the module's
 * own: `src/lib/modules/<m>/skills/<m>-<name>/`, with the `SKILL.md`, the
 * evaluation set and the record of the one standard
 * (`docs/agent-skill-standard.md`). There is nothing to register and nothing of
 * the module's code to import, so no seam in the import rule either: the one
 * loader reads the texts by path (`src/lib/agentic/flue/skills/index.ts`), and
 * the one scan, gate, resolver and pin hold for them as for the product's own.
 *
 * THE NAME SAYS WHOSE IT IS, as a job's does: `pm-…` is PM's and lives in PM's
 * directory, and a skill named for no module is the product's. So a name alone,
 * read from a profile or a run's row, says whether a workspace may have the
 * skill, no two directories can ship one name, and nothing new is stored.
 *
 * Each path is written out, and its directory holds a README while the module
 * has no skill: `tests/guardrails/catalogue-reaches-production.test.ts` derives
 * from these lines what the runtime image has to carry.
 */
import * as path from 'node:path';

import { moduleOfJobName, type GrantedModuleId } from './gate';

export const MODULE_SKILL_DIRECTORIES: Readonly<Record<GrantedModuleId, string>> = {
    CRM: path.join(process.cwd(), 'src/lib/modules/crm/skills'),
    ERP: path.join(process.cwd(), 'src/lib/modules/erp/skills'),
    PM: path.join(process.cwd(), 'src/lib/modules/pm/skills'),
};

/** The module whose skill a name names, or `null` for one of the product's own. */
export function moduleOfSkill(name: string): GrantedModuleId | null {
    return moduleOfJobName(name);
}
