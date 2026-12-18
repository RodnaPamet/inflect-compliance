/**
 * The PM module's perf run (Islestone module map, F3; owner decision 830):
 * the plan checks against the database `scripts/pm-seed-scale/seed.ts`
 * seeded, never the throwaway per-worker test databases, so it is a config of
 * its own and not a project of `jest.config.js` (whose `node` project ignores
 * `tests/pm-perf/`). `npm run test:pm-perf` runs it, in band; it refuses to
 * start without DIRECT_DATABASE_URL (`tests/pm-perf/plan-env.ts`). The nightly
 * `.github/workflows/pm-perf.yml` is its CI.
 *
 * It takes the `node` project's compilation and module mapping unchanged, and
 * none of its database set-up.
 */
const base = require('./jest.config.js');

const node = base.projects.find((p) => p.displayName === 'node');

module.exports = {
    rootDir: __dirname,
    displayName: 'pm-perf',
    preset: node.preset,
    testEnvironment: 'node',
    transform: node.transform,
    transformIgnorePatterns: node.transformIgnorePatterns,
    moduleNameMapper: node.moduleNameMapper,
    modulePathIgnorePatterns: node.modulePathIgnorePatterns,
    // jest.setup.js first (env validation off, as for every suite), then the
    // direct connection with auto_explain before anything loads Prisma.
    setupFiles: [...node.setupFiles, '<rootDir>/tests/pm-perf/plan-env.ts'],
    testMatch: ['<rootDir>/tests/pm-perf/**/*.test.ts'],
    testPathIgnorePatterns: ['<rootDir>/node_modules/', '<rootDir>/.claude/'],
    coveragePathIgnorePatterns: ['/node_modules/'],
};
