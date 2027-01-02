/**
 * The company papers list as rows for a file (Inflect Business P38): the
 * overdue report somebody hands to a lawyer, an auditor or an accountant.
 *
 * A file is read away from the page and its notices, so every row carries the
 * sentence that a finished task is no proof, how each source was read, and that
 * nobody has checked the list.
 */
import { companyPaper } from '@/lib/company-papers/catalogue';
import { byUrgency } from '@/lib/company-papers/standing';
import { runInTenantContext } from '@/lib/db-context';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import type { Locale } from '@/lib/locale-constants';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';
import { getCompanyPapers } from './company-papers';

export async function exportCompanyPapers(ctx: RequestContext, locale: Locale): Promise<{ rows: string[][]; day: string }> {
    const view = await getCompanyPapers(ctx);
    const t = await workspaceTranslator(locale, 'companyPapers');
    const papers = [...view.papers].sort(byUrgency);
    const rows = papers.map((p) => {
        const sources = companyPaper(p.paper)?.sources ?? [];
        return [
            t(`papers.${p.paper}.title`),
            t(`groups.${p.group}`),
            t(`states.${p.state}`),
            p.open?.dueOn ?? '',
            p.owner ? (p.owner.problem ? t(`ownerProblem.${p.owner.problem}`, { name: p.owner.name }) : p.owner.name) : '',
            p.last?.doneOn ?? '',
            p.last === null ? '' : p.last.evidence === null ? t('evidenceHidden') : String(p.last.evidence),
            p.belowPeople !== null ? t('belowPeople', { count: p.belowPeople }) : (p.reason ?? ''),
            sources.map((s) => `${s.act} (${t(`grades.${s.grade}`)}, ${s.readOn})`).join('; '),
            sources.map((s) => s.url).join(' '),
            t('notProof'),
        ];
    });
    await runInTenantContext(ctx, (db) =>
        logEvent(db, ctx, {
            action: 'COMPANY_PAPERS_EXPORTED',
            entityType: 'Tenant',
            entityId: ctx.tenantId,
            details: 'Exported the company papers list',
            detailsJson: { category: 'custom', event: 'company_papers_exported', papers: rows.length, overdue: view.summary.overdue },
        }),
    );
    const header = ['paper', 'group', 'state', 'due', 'owner', 'done', 'evidence', 'why', 'source', 'link', 'note'].map((c) => t(`export.${c}`));
    return { rows: [header, ...rows], day: view.today };
}
