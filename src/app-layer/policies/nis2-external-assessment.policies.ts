/**
 * Who may run an external (evidence-based) NIS2 gap assessment (#6286).
 *
 * Creating one, uploading evidence into it and removing a file take the admin
 * tier, the same gate as starting a self-assessment run
 * (`assertCanManageOnboarding`): an external assessment judges the whole
 * workspace against NIS2, and its evidence is the client's documents.
 * Reading one takes read access, like the self-assessment's history.
 */
import type { RequestContext } from '../types';
import { forbidden } from '@/lib/errors/types';

export type Nis2ExternalAssessmentRefusal = 'NIS2_EXTERNAL_ASSESSMENT_ADMIN_ONLY';

export function assertCanRunNis2ExternalAssessment(ctx: RequestContext): void {
    if (!ctx.permissions.canAdmin) {
        throw forbidden('Only administrators can run an external NIS2 assessment.', {
            reason: 'NIS2_EXTERNAL_ASSESSMENT_ADMIN_ONLY' satisfies Nis2ExternalAssessmentRefusal,
        });
    }
}
