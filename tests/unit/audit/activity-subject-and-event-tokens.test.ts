/**
 * The activity feed's subject and event resolution: which entity an action
 * NAMES (`RISK_CREATED` names a risk, a bare `UPDATE` names none), which
 * actions are whole sentences on their own (`AUTH_LOGIN_SUCCESS`), and the
 * `*_STATUS_CHANGED` suffix that reads before the single trailing verb.
 */
import {
    activityEventToken,
    activitySubject,
    activityVerbToken,
} from '@/lib/audit/activity-humanize';

describe('activitySubject', () => {
    it('treats a generic bare verb as naming no entity, so the row entity is used', () => {
        expect(activitySubject('UPDATE')).toEqual({ nounKey: null, bare: true });
        expect(activitySubject(' soft_delete ')).toEqual({ nounKey: null, bare: true });
    });

    it('reads the entity named before the verb', () => {
        expect(activitySubject('RISK_CREATED')).toEqual({ nounKey: 'risk', bare: false });
        expect(activitySubject('control_status_changed')).toEqual({ nounKey: 'control', bare: false });
    });

    it('names no entity when the prefix is not a known entity type', () => {
        expect(activitySubject('CONTROL_EVIDENCE_LINKED')).toEqual({ nounKey: null, bare: false });
    });

    it('names no entity when the action has no verb token', () => {
        expect(activitySubject('RISK_PONDERED')).toEqual({ nounKey: null, bare: false });
    });

    it('names no entity when the action is only the verb itself', () => {
        expect(activitySubject('APPROVED')).toEqual({ nounKey: null, bare: false });
        expect(activitySubject('STATUS_CHANGED')).toEqual({ nounKey: null, bare: false });
    });
});

describe('activityEventToken', () => {
    it('returns the canonical token for a whole-action event, whatever its casing', () => {
        expect(activityEventToken(' auth_login_success ')).toBe('AUTH_LOGIN_SUCCESS');
        expect(activityEventToken('MFA_ENROLLED')).toBe('MFA_ENROLLED');
    });

    it('returns null for an ordinary entity action', () => {
        expect(activityEventToken('RISK_CREATED')).toBeNull();
    });
});

describe('activityVerbToken', () => {
    it('maps a generic bare verb to its verb token', () => {
        expect(activityVerbToken('STATUS_CHANGE')).toEqual({ token: 'STATUS_CHANGED', fallback: 'status change' });
    });

    it('reads the two-word STATUS_CHANGED suffix before the trailing word', () => {
        expect(activityVerbToken('POLICY_STATUS_CHANGED')).toEqual({
            token: 'STATUS_CHANGED',
            fallback: 'policy status changed',
        });
    });

    it('falls back to the de-snaked action when no verb is known', () => {
        expect(activityVerbToken('TENANT__SEEDED_TWICE')).toEqual({ token: null, fallback: 'tenant seeded twice' });
    });
});
