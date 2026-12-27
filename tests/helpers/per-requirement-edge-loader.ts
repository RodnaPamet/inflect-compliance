/**
 * A mapping edge loader that asks the database for ONE requirement at a time:
 * the plain reading `preloadMappingEdges` is compared with. For tests only. In
 * the product it was one query per requirement visited, hundreds for one
 * comparison, which is why no product code offers it.
 */
import type { PrismaTx } from '@/lib/db-context';
import { activeMappingWindow, RequirementMappingRepository } from '@/app-layer/repositories/RequirementMappingRepository';
import type { MappingEdgeLoader } from '@/app-layer/services/mapping-resolution';

const requirement = {
    select: { id: true, code: true, title: true, frameworkId: true, framework: { select: { key: true, name: true } } },
} as const;

export function perRequirementEdgeLoader(db: PrismaTx): MappingEdgeLoader {
    return async (sourceRequirementId) => {
        const rows = await db.requirementMapping.findMany({
            where: { sourceRequirementId, ...activeMappingWindow() },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            include: { sourceRequirement: requirement, targetRequirement: requirement },
        });
        return rows.map(RequirementMappingRepository.resolveEdge);
    };
}
