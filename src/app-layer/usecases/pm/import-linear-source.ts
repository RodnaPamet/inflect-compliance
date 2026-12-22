/**
 * Connecting a Linear workspace, and importing one of its teams (Islestone module
 * A40a; Islestone's sub-phase 5.5c as its owner decisions 721, 722 and 727
 * describe it, never built there).
 *
 *   - Connect: the act of one who administers the module, a person, with a
 *     personal API key. The key is checked by asking Linear which workspace it
 *     opens, then stored encrypted under the workspace's key; connecting the same
 *     Linear workspace again replaces its key. Removal, the 30 days unused and a
 *     member's leaving are `import-source.ts`'s, for every source.
 *   - An import is one team's issues: the team's states are read once, bounded, and
 *     stored encrypted in the import's scope.
 */
import { connectLinear, readLinearCatalogue } from '@/app-layer/integrations/providers/pm-import/linear';
import { assertCanImport } from '@/app-layer/policies/pm/import';
import type { RequestContext } from '@/app-layer/types';
import type { ImportSourceDto, WorkImportDto } from '@/lib/pm/import/types';

import { askSource, checkedAtSource, createIssueImport, storeSource } from './import-source';
import { assertImportKindOpen } from './work-import';

/** Connect a Linear workspace with a personal API key (decision 721). */
export async function connectLinearSource(ctx: RequestContext, input: { token: string; label?: string | null }): Promise<ImportSourceDto> {
    await assertCanImport(ctx);
    assertImportKindOpen('LINEAR');
    const apiKey = input.token.trim();
    const workspace = await checkedAtSource('LINEAR', () => connectLinear({ apiKey }));
    return storeSource(ctx, {
        kind: 'LINEAR',
        workspaceId: workspace.id,
        host: `linear.app/${workspace.urlKey}`,
        label: input.label?.trim() || workspace.name,
        credential: { kind: 'linear', apiKey },
        secret: apiKey,
        audit: (again) => (again ? 'Connected a Linear workspace for imports again' : 'Connected a Linear workspace for imports'),
        metadata: {},
    });
}

/** A new import of one Linear team (decision 727). "Import again" names the earlier import of the same team. */
export async function createLinearImport(ctx: RequestContext, input: { sourceId: string; teamId: string; previousImportId?: string | null }): Promise<WorkImportDto> {
    await assertCanImport(ctx);
    assertImportKindOpen('LINEAR');
    const { answer: catalogue, source } = await askSource(ctx, input.sourceId, 'LINEAR', (conn) => readLinearCatalogue(conn, input.teamId));
    return createIssueImport(ctx, source, { kind: 'linear', version: 1, site: source.sourceHost, workspaceId: source.sourceWorkspaceId, catalogue }, {
        previousImportId: input.previousImportId ?? null,
        details: 'Started a Linear import',
        metadata: { statuses: catalogue.statuses.length },
    });
}
