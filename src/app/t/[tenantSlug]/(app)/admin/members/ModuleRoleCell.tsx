'use client';

/**
 * A member's role within a role-layered module, on the Members page (owner
 * decisions 802 and 817 to 820; today only PM, Islestone's module).
 *
 * The page renders one column per layered module the workspace holds. A
 * member with no row takes the default from their inflect role (decision 817),
 * shown as "Default: Member"; a row overrides it. The workspace's owner is
 * always the module's owner, and an External auditor or a Client holds no
 * module role, so neither is offered a change.
 *
 * A holder of `admin.members` changes it (decision 818); the module's owner
 * role is offered only with `admin.owner_management`, and a module owner's row
 * is changed only by such a holder. Choosing a value saves at once, naming the
 * row's version as read, as the line-of-defence column does. The server asks
 * every rule again (`setMembershipModuleRole`).
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import type { Role } from '@prisma/client';

import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import type { ModuleRoleLayer } from '@/lib/modules/role-layers';

/** The option that stands for "no row": the default from the inflect role. */
export const MODULE_ROLE_DEFAULT = 'DEFAULT';

const CONFINED_ROLES: readonly string[] = ['EXTERNAL_AUDITOR', 'CLIENT'];

export type ModuleRoleMember = {
    id: string;
    role: string;
    status: string;
    moduleRoles?: readonly { module: string; role: string; version: number }[];
};

/** The member's row for the layer's module, if any. */
export function moduleRoleRowOf(member: ModuleRoleMember, layer: ModuleRoleLayer) {
    return member.moduleRoles?.find((r) => r.module === layer.module) ?? null;
}

export function ModuleRoleCell({
    member,
    layer,
    moduleName,
    canManageMembers,
    canManageOwnerRoles,
    saving,
    onChange,
}: {
    member: ModuleRoleMember;
    layer: ModuleRoleLayer;
    moduleName: string;
    canManageMembers: boolean;
    canManageOwnerRoles: boolean;
    saving: boolean;
    onChange: (role: string | null) => void;
}) {
    const t = useTranslations('admin.members.moduleRole');
    const row = moduleRoleRowOf(member, layer);
    const defaultRole = layer.resolve(null, member.role as Role);
    const roleLabel = (role: string | null) => (role === null ? t('none') : t(`roles.${role}`));
    const ownerRole = layer.roles[0];

    const options: ComboboxOption[] = useMemo(
        () => [
            {
                value: MODULE_ROLE_DEFAULT,
                label: t('default', { role: defaultRole === null ? t('none') : t(`roles.${defaultRole}`) }),
            },
            ...layer.assignableRoles
                .filter((r) => r !== ownerRole || canManageOwnerRoles)
                .map((r) => ({ value: r, label: t(`roles.${r}`) })),
        ],
        [t, layer, defaultRole, ownerRole, canManageOwnerRoles],
    );

    const fixed = member.role === 'OWNER' || CONFINED_ROLES.includes(member.role);
    const editable =
        canManageMembers &&
        !fixed &&
        member.status === 'ACTIVE' &&
        (row?.role !== ownerRole || canManageOwnerRoles);

    if (!editable) {
        const shown = member.role === 'OWNER' ? ownerRole : (row?.role ?? null);
        return (
            <span id={`module-role-${layer.module}-${member.id}`} className="text-xs text-content-muted">
                {shown !== null ? roleLabel(shown) : t('default', { role: roleLabel(defaultRole) })}
            </span>
        );
    }
    const current = row?.role ?? MODULE_ROLE_DEFAULT;
    return (
        <Combobox
            hideSearch
            id={`module-role-select-${layer.module}-${member.id}`}
            selected={options.find((o) => o.value === current) ?? null}
            setSelected={(opt) => {
                if (opt && opt.value !== current) onChange(opt.value === MODULE_ROLE_DEFAULT ? null : opt.value);
            }}
            options={options}
            matchTriggerWidth
            disabled={saving}
            buttonProps={{ className: 'text-xs py-1 px-2 w-full sm:w-36', 'aria-label': t('column', { module: moduleName }) }}
        />
    );
}
