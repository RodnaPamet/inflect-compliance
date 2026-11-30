/**
 * #6037 — who may read, post, edit and remove a comment
 * (`src/lib/comments/comment-rules.ts`; owner decisions 2026-11-30).
 */
import { getPermissionsForRole, type PermissionSet } from '@/lib/permissions';
import {
    commentEditRefusal,
    commentRemoveRefusal,
    COMMENT_TARGET_TYPES,
    mayCommentOn,
    mayReadCommentTarget,
    type CommentViewer,
} from '@/lib/comments/comment-rules';

type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'AUDITOR' | 'READER' | 'AI_ADMIN';

const viewer = (role: Role, userId = 'u-1', appPermissions?: PermissionSet | null): CommentViewer => ({
    userId,
    permissions: {
        canRead: true,
        canWrite: role === 'OWNER' || role === 'ADMIN' || role === 'EDITOR',
        canAdmin: role === 'OWNER' || role === 'ADMIN',
    },
    appPermissions: appPermissions === undefined ? getPermissionsForRole(role) : appPermissions,
});

describe('reading and posting', () => {
    it.each(COMMENT_TARGET_TYPES)('every built-in role reads a %s thread', (type) => {
        for (const role of ['OWNER', 'ADMIN', 'EDITOR', 'AUDITOR', 'READER', 'AI_ADMIN'] as const) {
            expect(mayReadCommentTarget(viewer(role), type)).toBe(true);
        }
    });

    it('OWNER, ADMIN, EDITOR and AUDITOR post; READER and AI_ADMIN do not', () => {
        expect((['OWNER', 'ADMIN', 'EDITOR', 'AUDITOR'] as const).every((r) => mayCommentOn(viewer(r), 'CONTROL'))).toBe(true);
        expect(mayCommentOn(viewer('READER'), 'CONTROL')).toBe(false);
        expect(mayCommentOn(viewer('AI_ADMIN'), 'CONTROL')).toBe(false);
    });

    it('the item’s own view key decides: a custom role without evidence.view reads and posts no evidence comment', () => {
        const perms = getPermissionsForRole('EDITOR');
        const noEvidence = viewer('EDITOR', 'u-1', { ...perms, evidence: { ...perms.evidence, view: false } });
        expect(mayReadCommentTarget(noEvidence, 'EVIDENCE')).toBe(false);
        expect(mayCommentOn(noEvidence, 'EVIDENCE')).toBe(false);
        expect(mayCommentOn(noEvidence, 'CONTROL')).toBe(true);
    });

    it('no granular layer: the coarse tier decides', () => {
        expect(mayCommentOn(viewer('EDITOR', 'u-1', null), 'FINDING')).toBe(true);
        expect(mayCommentOn(viewer('READER', 'u-1', null), 'FINDING')).toBe(false);
    });
});

describe('editing and removing', () => {
    const mine = { authorUserId: 'u-1', removedAt: null };
    const theirs = { authorUserId: 'u-2', removedAt: null };
    const removed = { authorUserId: 'u-1', removedAt: new Date() };

    it('only the author edits, and never a removed comment', () => {
        expect(commentEditRefusal(viewer('AUDITOR'), mine)).toBeNull();
        expect(commentEditRefusal(viewer('ADMIN'), theirs)).toBe('NOT_AUTHOR');
        expect(commentEditRefusal(viewer('AUDITOR'), removed)).toBe('COMMENT_REMOVED');
    });

    it('the author removes their own; a moderator anybody’s; nobody else', () => {
        expect(commentRemoveRefusal(viewer('AUDITOR'), mine)).toBeNull();
        expect(commentRemoveRefusal(viewer('ADMIN'), theirs)).toBeNull();
        expect(commentRemoveRefusal(viewer('OWNER'), theirs)).toBeNull();
        expect(commentRemoveRefusal(viewer('EDITOR'), theirs)).toBe('NOT_AUTHOR_OR_MODERATOR');
        expect(commentRemoveRefusal(viewer('AUDITOR'), theirs)).toBe('NOT_AUTHOR_OR_MODERATOR');
        expect(commentRemoveRefusal(viewer('ADMIN'), removed)).toBe('COMMENT_REMOVED');
    });

    it('an author who lost comments.create edits and removes nothing', () => {
        expect(commentEditRefusal(viewer('READER'), mine)).toBe('NO_COMMENT_PERMISSION');
        expect(commentRemoveRefusal(viewer('READER'), mine)).toBe('NOT_AUTHOR_OR_MODERATOR');
    });
});
