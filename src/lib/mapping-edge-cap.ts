/**
 * The bound on the requirement-mapping edges one inherited-coverage read takes
 * (`loadInheritedCoverage` in `app-layer/services/inherited-requirement-coverage.ts`).
 *
 * It lives here, in a module with no imports, because two kinds of reader need
 * it: the server read that applies it, and the pages that tell a user their
 * inherited-coverage figures were built from a cut read (`<TruncationBanner
 * cap={MAPPING_EDGE_CAP}>`). The service re-exports it, so there is one value
 * and a client component never imports a module that reaches the database.
 */
export const MAPPING_EDGE_CAP = 2000;
