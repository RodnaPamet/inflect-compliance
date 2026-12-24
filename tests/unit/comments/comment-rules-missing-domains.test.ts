/**
 * The comment rules read a granular permission set that may lack a domain
 * entirely. A missing domain grants nothing: no read of the item, no posting,
 * no moderation. With no granular layer the coarse tier decides, and without
 * the coarse read nothing at all is readable.
 */
import {
    commentRemoveRefusal,
    holdsCommentCreate,
    holdsCommentModerate,
    mayReadCommentTarget,
    COMMENT_TARGET_TYPES,
    type CommentViewer,
} from '@/lib/comments/comment-rules';

type AppPermissions = NonNullable<CommentViewer['appPermissions']>;

/** A granular set holding no domain at all, as a sparse context could carry. */
const EMPTY_GRANULAR = {} as unknown as AppPermissions;

function viewer(overrides: Partial<CommentViewer>): CommentViewer {
    return {
        userId: 'u-maria',
        permissions: { canRead: true, canWrite: true, canAdmin: true },
        ...overrides,
    };
}

describe('comment rules over a permission set missing its domains', () => {
    it.each(COMMENT_TARGET_TYPES)('refuses reading a %s when its domain is absent', (type) => {
        expect(mayReadCommentTarget(viewer({ appPermissions: EMPTY_GRANULAR }), type)).toBe(false);
    });

    it('holds neither comments.create nor comments.moderate without a comments domain', () => {
        const v = viewer({ appPermissions: EMPTY_GRANULAR });
        expect(holdsCommentCreate(v)).toBe(false);
        expect(holdsCommentModerate(v)).toBe(false);
    });

    it('refuses an author removing their own comment when the comments domain is absent', () => {
        expect(
            commentRemoveRefusal(viewer({ appPermissions: EMPTY_GRANULAR }), { authorUserId: 'u-maria', removedAt: null }),
        ).toBe('NOT_AUTHOR_OR_MODERATOR');
    });
});

describe('comment rules with no granular layer', () => {
    it('reads nothing without the coarse read, whatever the item', () => {
        expect(mayReadCommentTarget(viewer({ permissions: { canRead: false, canWrite: true, canAdmin: true } }), 'CONTROL')).toBe(
            false,
        );
    });

    it('moderates exactly when the coarse admin tier is held', () => {
        expect(holdsCommentModerate(viewer({ permissions: { canRead: true, canWrite: true, canAdmin: true } }))).toBe(true);
        expect(holdsCommentModerate(viewer({ permissions: { canRead: true, canWrite: true, canAdmin: false } }))).toBe(false);
    });

    it('lets a coarse admin remove somebody else’s comment', () => {
        expect(commentRemoveRefusal(viewer({}), { authorUserId: 'u-petar', removedAt: null })).toBeNull();
    });
});
