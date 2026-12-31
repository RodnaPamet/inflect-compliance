/**
 * Seed people the audit acts as beyond the tenant and org owners, kept apart
 * from `auth.ts` so the fixture list can name them without loading Playwright.
 * The password is the seed's shared one (`prisma/seed.ts`, and `DEFAULT_USER`
 * in `tests/e2e/e2e-utils.ts`): a throwaway database's, never a real account's.
 */
const SEED_PASSWORD = 'password123'; // pragma: allowlist secret

/**
 * The seed's Client (Infleqt Audit 2H, #6235): a client manager in the audit
 * firm `acme-audit`'s client workspace `acme-client`. The Client's namespace
 * admits that role alone, so its pages are measured signed in as this person.
 */
export const CLIENT_USER = { email: 'client@acme.com', password: SEED_PASSWORD };
/** The seed's partner, who owns `acme-client` and asks the Client for evidence. */
export const CLIENT_FIRM_USER = { email: 'partner@acme.com', password: SEED_PASSWORD };
/** The owner of the seed's PM workspace (`prisma/pm-workspace-seed.ts`), who opens the module's pages. */
export const PM_OWNER_USER = { email: 'pm-owner@acme.com', password: SEED_PASSWORD };
/** The owner of the audit's CRM and ERP workspaces (`business-seed.ts`), in person and with every view held per person. */
export const BUSINESS_OWNER_USER = { email: 'business-owner@acme.com', password: SEED_PASSWORD };
