/**
 * In production a password signs in only once its address is confirmed.
 *
 * `authenticateWithPassword` refuses an unconfirmed account only while
 * `AUTH_REQUIRE_EMAIL_VERIFICATION` is "1", and the variable is optional and
 * off by default, so dropping the line from the production Compose file turns
 * the refusal off with nothing failing. The refusal itself is tested in
 * `tests/unit/credentials-auth.test.ts`; this holds that production asks for it.
 *
 * Turning it off is an owner decision: change this test in the same diff.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';

const COMPOSE = path.resolve(__dirname, '../../deploy/docker-compose.prod.yml');

it('the production app service requires a confirmed address for a password sign-in', () => {
    const doc = yaml.load(fs.readFileSync(COMPOSE, 'utf8')) as {
        services: Record<string, { environment?: Record<string, string> }>;
    };
    // `environment:` wins over `env_file:`, so this value is the running one.
    // The exact string: the code compares with '1', and an unquoted YAML 1 or
    // `true` would be refused by the env schema or read as off.
    expect(doc.services.app.environment?.AUTH_REQUIRE_EMAIL_VERIFICATION).toBe('1');
});
