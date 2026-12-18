/**
 * Framework usecase barrel export.
 *
 * All public functions are re-exported here so existing imports
 * from '@/app-layer/usecases/framework' resolve to this index.
 */

// Catalog (read-only framework queries)
export {
    listFrameworks,
    listInstallableFrameworks,
    resolveFrameworkPackKeys,
    getFramework,
    getFrameworkRequirements,
    listFrameworkPacks,
} from './catalog';

// Hierarchical tree view (Epic 46)
export { getFrameworkTree, reorderFrameworkRequirements } from './tree';

// Install operations (pack, template, bulk)
export {
    previewPackInstall,
    previewPacksInstall,
    installPack,
    installPacks,
    removeChosenPack,
    installSingleTemplate,
    bulkInstallTemplates,
    bulkMapControls,
} from './install';

// Coverage, templates, & readiness
export {
    computeCoverage,
    isFrameworkInUse,
    listFrameworksInUse,
    listTemplates,
    exportCoverageData,
    generateReadinessReport,
    exportReadinessReport,
} from './coverage';

// Coverage inherited from the tenant's other frameworks through mappings
export { computeInheritedCoverage, summariseInheritedReach } from './inherited-coverage';
export type {
    InheritedCoverageReport,
    InheritedRequirementEntry,
    InheritedRequirementStatus,
} from './inherited-coverage';

// The evidence-gap panel (F2): advisory, admins only, never coverage
export { getFrameworkEvidenceGaps, EVIDENCE_GAP_PANEL_HORIZON_DAYS } from './evidence-gaps';
export type { FrameworkEvidenceGaps } from './evidence-gaps';

// Requirements diff (read-only)
export { computeRequirementsDiff } from './fixtures';
