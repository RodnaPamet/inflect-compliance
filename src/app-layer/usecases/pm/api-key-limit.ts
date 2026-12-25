/**
 * The projects an API key is limited to (Islestone module A37a; Islestone's
 * `usecases/api-keys.ts`, its `cleanProjects` and the projects of `toData`,
 * same licensor; its owner decision 648).
 *
 * The keys are the Platform's, and so are their create, list and revoke
 * (`src/app-layer/usecases/api-keys.ts`). This is the hook that adds the
 * module's part to each (`src/lib/modules/api-key-limits.ts`):
 *
 *   - at most 50 projects, each one the person making the key sees now; the row
 *     is written in the key's own transaction, so a key that asked for a limit
 *     never exists without it;
 *   - read again on every request the key makes. The answer is what
 *     `resolveProjectVisibility` narrows the key to, so every list, count,
 *     search and write that asks for the caller's visibility honours it;
 *   - a project that is deleted or purged only shrinks what the key sees. A key
 *     whose projects are all gone sees none.
 */
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ApiKeyLimitRepository } from '@/app-layer/repositories/pm/ApiKeyLimitRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { badRequest } from '@/lib/errors/types';
import type { ApiKeyLimitHook, ModuleKeyLimitView } from '@/lib/modules/api-key-limit-types';
import { PM_API_KEY_PROJECTS_MAX } from '@/lib/modules/pm/contract/api-keys';
import { runInPmReadContext } from '@/lib/pm/db-context';

export const pmApiKeyLimitHook: ApiKeyLimitHook = {
    async read(ctx) {
        const apiKeyId = ctx.apiKeyId;
        // No key to read a limit for is no answer to give: it narrows to nothing.
        if (!apiKeyId) return { projectIds: [] };
        return { projectIds: await runInPmReadContext(ctx, (db) => ApiKeyLimitRepository.projectsOf(db, ctx, apiKeyId)) };
    },

    async write(db, ctx, apiKeyId, requested) {
        const asked = requested?.projectIds;
        if (asked === undefined || asked === null) return { projectIds: null };
        const ids = [...new Set(asked)];
        if (ids.length === 0) throw badRequest('Name at least one project, or none for every project.', { field: 'projectIds' });
        if (ids.length > PM_API_KEY_PROJECTS_MAX) {
            throw badRequest(`A key is limited to at most ${PM_API_KEY_PROJECTS_MAX} projects.`, { field: 'projectIds' });
        }
        const visible = await ProjectRepository.visibleByIds(db, ctx, await visibleProjects(ctx, db), ids);
        if (visible.length !== ids.length) throw badRequest('A named project was not found.', { field: 'projectIds', reason: 'PROJECT_NOT_FOUND' });
        const projectIds = visible.map((p) => p.id).sort();
        await ApiKeyLimitRepository.insert(db, ctx, apiKeyId, projectIds);
        return { projectIds };
    },

    async describe(ctx, apiKeyIds) {
        return runInPmReadContext(ctx, async (db) => {
            const limits = await ApiKeyLimitRepository.listFor(db, ctx, apiKeyIds);
            const named = [...new Set(limits.flatMap((l) => l.projectIds))];
            const seen = new Map(
                (await ProjectRepository.visibleByIds(db, ctx, await visibleProjects(ctx, db), named)).map((p) => [p.id, { id: p.id, name: p.name, keyPrefix: p.keyPrefix }]),
            );
            return new Map(
                limits.map((l): [string, ModuleKeyLimitView] => {
                    const projects = l.projectIds.flatMap((id) => seen.get(id) ?? []);
                    return [l.apiKeyId, { projects, hiddenProjectCount: l.projectIds.length - projects.length }];
                }),
            );
        });
    },
};
