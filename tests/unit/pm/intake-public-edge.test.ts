/**
 * The PM module's public intake surface at the edge (Islestone module A9b;
 * Islestone's `tests/unit/intake/public-edge.test.ts`, same licensor): the
 * read-tier key the middleware meters each public path under, the paths the
 * edge opens, and the deployment switch.
 */
import { isPublicPath, pmPublicIntakeRateKey } from '@/lib/auth/guard';
import { isPmPublicIntakeOpen } from '@/lib/pm/intake/public-switch';

const ID = 'AbCdEfGhIjKlMnOpQrStUv';

describe('the edge key of a public intake path', () => {
    it('keys a form and its submit by the form, the confirmation by nothing but the address', () => {
        expect(pmPublicIntakeRateKey(`/pm-forms/${ID}`)).toBe(`pmintakeform:${ID}`);
        expect(pmPublicIntakeRateKey('/pm-forms/confirm/sometoken')).toBe('pmintakeconfirm');
        expect(pmPublicIntakeRateKey(`/api/pm-intake/forms/${ID}`)).toBe(`pmintakeform:${ID}`);
        expect(pmPublicIntakeRateKey('/api/pm-intake/confirm')).toBe('pmintakeconfirm');
    });

    it('pools every id that is not a public id, so guessing mints no fresh budget', () => {
        for (const p of ['/pm-forms/', '/pm-forms/short', '/pm-forms/confirm', `/pm-forms/${ID}/x`, '/api/pm-intake/forms/short', '/api/pm-intake/forms/<script>', `/api/pm-intake/forms/${ID}/x`, '/api/pm-intake/forms', '/api/pm-intake/forms/', '/api/pm-intake']) {
            expect({ p, key: pmPublicIntakeRateKey(p) }).toEqual({ p, key: 'pmintakeform:invalid' });
        }
    });

    it('leaves every other path alone', () => {
        for (const p of ['/pm/forms', '/pm-forms', `/pm-formsx/${ID}`, '/t/acme/pm-forms/x', '/api/t/acme/pm/intake/forms', '/t/acme/pm/intake', '/api/pm-intakes/confirm', '/api/crm-intake/x', '/']) {
            expect({ p, key: pmPublicIntakeRateKey(p) }).toEqual({ p, key: null });
        }
    });

    it('opens the two pages and the two routes, and nothing beside them', () => {
        expect(isPublicPath(`/pm-forms/${ID}`)).toBe(true);
        expect(isPublicPath('/pm-forms/confirm/sometoken')).toBe(true);
        expect(isPublicPath(`/api/pm-intake/forms/${ID}`)).toBe(true);
        expect(isPublicPath('/api/pm-intake/confirm')).toBe(true);
        for (const p of ['/pm-forms', `/pm-formsx/${ID}`, '/pm/forms', '/api/pm-intake', '/api/pm-intake/forms', `/api/pm-intake/forms/${ID}/requests`, '/api/pm-intake/confirm/x', '/api/pm-intake/blocked-senders', '/api/t/acme/pm/intake/forms']) {
            expect({ p, open: isPublicPath(p) }).toEqual({ p, open: false });
        }
    });
});

describe('the public intake switch', () => {
    const saved = { flag: process.env.PM_INTAKE_PUBLIC_FORMS, node: process.env.NODE_ENV };
    afterEach(() => {
        if (saved.flag === undefined) delete process.env.PM_INTAKE_PUBLIC_FORMS;
        else process.env.PM_INTAKE_PUBLIC_FORMS = saved.flag;
        (process.env as Record<string, string | undefined>).NODE_ENV = saved.node;
    });

    it('is closed in production unless opened, and open elsewhere unless closed', () => {
        delete process.env.PM_INTAKE_PUBLIC_FORMS;
        (process.env as Record<string, string>).NODE_ENV = 'production';
        expect(isPmPublicIntakeOpen()).toBe(false);
        process.env.PM_INTAKE_PUBLIC_FORMS = '1';
        expect(isPmPublicIntakeOpen()).toBe(true);
        (process.env as Record<string, string>).NODE_ENV = 'development';
        process.env.PM_INTAKE_PUBLIC_FORMS = '0';
        expect(isPmPublicIntakeOpen()).toBe(false);
        delete process.env.PM_INTAKE_PUBLIC_FORMS;
        expect(isPmPublicIntakeOpen()).toBe(true);
    });
});
