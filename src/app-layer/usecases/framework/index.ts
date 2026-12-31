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

// The mapping walk's two reports on the framework page: a requirement's
// traceability and "Compare with…" (both carry `depthLimited`)
export { traceRequirement, compareFrameworks } from './mapping-reports';
export type {
    RequirementTraceView,
    RequirementTraceFinding,
    FrameworkComparisonView,
    FrameworkComparisonEntry,
} from './mapping-reports';

// The evidence-gap panel (F2): advisory, admins only, never coverage
export { getFrameworkEvidenceGaps, EVIDENCE_GAP_PANEL_HORIZON_DAYS } from './evidence-gaps';
export type { FrameworkEvidenceGaps } from './evidence-gaps';

// How one framework stood on two dates, from the coverage history
export { compareCoverageOverTime } from './coverage-history';
export type { FrameworkCoverageHistory, CoverageHistoryComparison, CoverageHistoryChangeView } from './coverage-history';

// Requirements diff (read-only)
export { computeRequirementsDiff } from './fixtures';
