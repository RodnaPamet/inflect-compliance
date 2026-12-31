import { ProjectPeopleView } from '@/components/pm/projects/access/ProjectPeopleView';
import { projectPeoplePageContext } from '@/lib/pm/server/project-access-pages.server';

export const dynamic = 'force-dynamic';

/**
 * Who can see one PM project (Islestone module 8.4d), and its guests (8.4g), reached from
 * the project's page, from its work items and from Settings → Projects. A project the reader does not see is
 * a 404.
 */
export default async function PmProjectPeoplePage({ params }: { params: Promise<{ tenantSlug: string; projectKey: string }> }) {
    const { tenantSlug, projectKey } = await params;
    const { project, access, guests, guestsOpen, isOwner } = await projectPeoplePageContext(tenantSlug, decodeURIComponent(projectKey));
    return <ProjectPeopleView project={project} access={access} guests={guests} guestsOpen={guestsOpen} isOwner={isOwner} back={{ smart: true }} />;
}
