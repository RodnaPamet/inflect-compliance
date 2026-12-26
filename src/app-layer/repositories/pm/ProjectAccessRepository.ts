/**
 * Which projects of a workspace are private, and who is in them (Islestone
 * module 8.4a; Islestone's roadmap 8.4, same licensor).
 *
 * THIS IS THE PLACE 8.4b CHANGES, and the only one. No project can be private
 * yet, so the answer is the same for everybody and costs no query. 8.4b fills
 * {@link ProjectAccessRepository.accessOf} from its column and its table of
 * people; the policy (`policies/pm/project-visibility.ts`) turns the answer into
 * what a person sees, and every read, list of people and live notice asks the
 * policy. Until then `tests/integration/pm-project-canary.test.ts` puts a private
 * project in here to show that they all do.
 */
import type { PrismaTx } from '@/lib/db-context';

export interface ProjectAccess {
    /** The workspace's private projects. */
    readonly privateIds: readonly string[];
    /** Per project, those of the people asked about who are in it. */
    readonly peopleIn: ReadonlyMap<string, ReadonlySet<string>>;
    /**
     * Every project of the workspace, in the order of their ids, archived and
     * deleted ones too (each read leaves those out itself). Empty while none is
     * private: nobody needs it then.
     */
    readonly allIds: readonly string[];
}

const NONE_PRIVATE: ProjectAccess = { privateIds: [], peopleIn: new Map(), allIds: [] };

export class ProjectAccessRepository {
    /** The private projects of a workspace, and which of `userIds` are in them. */
    static async accessOf(_db: PrismaTx, _tenantId: string, _userIds: readonly string[]): Promise<ProjectAccess> {
        return NONE_PRIVATE;
    }
}
