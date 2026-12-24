/**
 * THE CRYPTOGRAPHY INVENTORY IS COMPLETE (#6087, post-quantum step 2).
 *
 * `docs/cryptography-inventory.md` lists every public-key use, because a
 * quantum computer breaks those and the steps of #6085 move them one by one.
 * A list written once goes stale the day somebody adds a `crypto.sign`, a JWT
 * algorithm or a signature library, so this test holds it:
 *
 *   1. every file with a public-key use (found from the syntax tree by
 *      `tests/helpers/public-key-uses.ts`) is in `CLASSIFIED_SITES`;
 *   2. every file listed there still has one, so the list cannot outlive the
 *      code it describes;
 *   3. every row a site names is a row of the inventory's tables.
 *
 * The population is what git lists under `src/` and `scripts/`, tests
 * excluded, plus the compiled modules of `@rodnapamet/scanent-contract`,
 * whose signature checks `src/` re-exports. A new verifier in a scanent
 * release fails this test until it is classified.
 *
 * The fix for a failure is never to widen the detector's blind spots: add the
 * use to the inventory (or choose its row) and the file here, in the same
 * pull request.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { REPO_ROOT, repoFiles, repoRelative } from '../helpers/repo-files';
import { findPublicKeyUses } from '../helpers/public-key-uses';

const INVENTORY = path.join(REPO_ROOT, 'docs/cryptography-inventory.md');
/** How the package's modules are named in `CLASSIFIED_SITES` and in messages. */
const SCANENT_DIST = '@rodnapamet/scanent-contract/dist';
/**
 * Where Node finds the package's compiled modules. Resolved, never built from
 * `node_modules/…`: a worktree checkout has no install of its own and finds
 * the primary clone's by walking up (`dependency-paths-are-resolved`).
 */
const scanentDistDir = (): string => path.dirname(require.resolve('@rodnapamet/scanent-contract/harness-contract'));

/** One file, the inventory row that classifies it. */
const CLASSIFIED_SITES: Readonly<Record<string, string>> = {
    // A2A (Ed25519, us): steps 5 and 6.
    'src/lib/agentic/a2a/signing-key.ts': 'PK-03',
    'src/lib/agentic/a2a/receipt.ts': 'PK-04',
    'src/lib/agentic/a2a/own-card.ts': 'PK-05',
    'src/lib/agentic/a2a/invitation.ts': 'PK-06',
    // The workspace key's ML-DSA-65 half and the card's stored signatures (step 6).
    'src/app-layer/usecases/a2a-signing-key.ts': 'PK-05',
    // The suite every A2A verifier requires (step 5), and the readers that
    // report which suite a stored receipt or a peer's key carries.
    'src/lib/agentic/a2a/signer-key.ts': 'PK-04',
    'src/app-layer/usecases/a2a-messages.ts': 'PK-04',
    'src/app/t/[tenantSlug]/(app)/agents/peers/[peerId]/page.tsx': 'PK-04',
    'src/app/t/[tenantSlug]/(app)/agents/peers/[peerId]/PeerDetailClient.tsx': 'PK-04',
    // The signature module every Inflect signature goes through: step 3.
    'src/lib/security/signature-suite.ts': 'PK-17',
    // Scanner and prober report signatures, verified in the scanent package.
    [`${SCANENT_DIST}/harness-contract.js`]: 'PK-07',
    [`${SCANENT_DIST}/receipt-verification.js`]: 'PK-07',
    // The outside receipt signer's algorithm, named where its receipts are read.
    'src/app-layer/usecases/agent-action-receipt.ts': 'PK-09',
    // Web Bot Auth (Ed25519 per the IETF draft): decision D4.
    'src/lib/web-bot-auth/key.ts': 'PK-10',
    'src/lib/web-bot-auth/message-signature.ts': 'PK-10',
    'src/lib/web-bot-auth/sign.ts': 'PK-10',
    'src/lib/web-bot-auth/directory.ts': 'PK-10',
    // The weekly check of that directory against Cloudflare's validator: test keys.
    'scripts/web-bot-auth/validate-directory.ts': 'PK-10',
    // The other direction: a visiting agent's signature, a label only.
    'src/lib/web-bot-auth/verify.ts': 'PK-19',
    'src/lib/web-bot-auth/directory-reader.ts': 'PK-19',
    // Algorithms a third party chooses: step 8.
    'src/lib/security/oidc-client.ts': 'PK-11',
    'src/lib/security/saml-client.ts': 'PK-12',
    'src/app-layer/integrations/providers/google-workspace/index.ts': 'PK-13',
    'src/app-layer/integrations/providers/microsoft-agent-365/bot-framework-token.ts': 'PK-18',
    // Test data.
    'scripts/mobile-audit/fixtures.ts': 'PK-16',
    // Symmetric, but named by a token library and an algorithm literal.
    'src/lib/agentic/a2a/host-consumer.ts': 'SY-01',
};

const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs'] as const;
const isTest = (rel: string) => /(^|\/)(__tests__|__mocks__)\//.test(rel) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel);

function detectedSites(): Map<string, string[]> {
    const found = new Map<string, string[]>();
    for (const under of ['src', 'scripts']) {
        for (const abs of repoFiles({ under, extensions: EXTENSIONS })) {
            const rel = repoRelative(abs);
            if (isTest(rel)) continue;
            const uses = findPublicKeyUses(rel, fs.readFileSync(abs, 'utf8'));
            if (uses.length) found.set(rel, uses.map((u) => `${u.name} (line ${u.line})`));
        }
    }
    // The package's schemas name `ed25519` in every contract that only hands the
    // check on, so its literals are not counted: its calls are.
    const dist = scanentDistDir();
    for (const name of fs.readdirSync(dist).filter((n) => n.endsWith('.js')).sort()) {
        const rel = `${SCANENT_DIST}/${name}`;
        const uses = findPublicKeyUses(rel, fs.readFileSync(path.join(dist, name), 'utf8'), { literals: false });
        if (uses.length) found.set(rel, uses.map((u) => `${u.name} (line ${u.line})`));
    }
    return found;
}

/** The row IDs in the first column of the inventory's tables. */
function inventoryRows(): Set<string> {
    const rows = new Set<string>();
    for (const line of fs.readFileSync(INVENTORY, 'utf8').split('\n')) {
        const m = /^\|\s*((?:PK|SY)-\d{2})\s*\|/.exec(line);
        if (m) rows.add(m[1]);
    }
    return rows;
}

describe('the cryptography inventory (#6087)', () => {
    const found = detectedSites();

    it('classifies every file that uses public-key cryptography', () => {
        const unclassified = [...found.entries()]
            .filter(([file]) => !(file in CLASSIFIED_SITES))
            .map(([file, uses]) => `${file}: ${uses.join(', ')}`);
        if (unclassified.length) {
            throw new Error(
                'A public-key use is not in docs/cryptography-inventory.md. Add a row there (or choose one), and add the ' +
                    `file to CLASSIFIED_SITES in this test, in the same pull request:\n\n  ${unclassified.join('\n  ')}`,
            );
        }
    });

    it('lists no file that no longer uses it', () => {
        const stale = Object.keys(CLASSIFIED_SITES).filter((file) => !found.has(file));
        expect(stale).toEqual([]);
    });

    it('names only rows the inventory has', () => {
        const rows = inventoryRows();
        const missing = [...new Set(Object.values(CLASSIFIED_SITES))].filter((row) => !rows.has(row));
        expect(missing).toEqual([]);
    });

    it('reads a population, never an empty one', () => {
        // Zero is never complete: a path or package move that empties the scan
        // would otherwise pass every assertion above.
        expect(found.size).toBeGreaterThanOrEqual(Object.keys(CLASSIFIED_SITES).length);
        expect(fs.readdirSync(scanentDistDir()).some((n) => n.endsWith('.js'))).toBe(true);
    });
});
