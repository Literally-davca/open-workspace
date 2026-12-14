/**
 * Five-tier RBAC model for EP Workspace:
 * - `primary_admin`: Owner / Superadmin (cannot be deleted, manages OIDC, plugins, mail server, backups)
 * - `admin`: Administrator (manages users, roles except primary_admin, mailboxes, groups, domains, quotas)
 * - `manager`: Team manager (manages membership in assigned shared mailboxes & Shared Drives)
 * - `user`: Standard workspace member (own mailbox, assigned shared mailboxes, Drive, Docs, Calendar)
 * - `guest`: External collaborator (restricted to explicitly shared Drive/Docs items, no mailbox/directory)
 */
export type WorkspaceRole = "primary_admin" | "admin" | "manager" | "user" | "guest";

export type RolePermissions = {
	canManageSystem: boolean;
	canManageUsers: boolean;
	canManageDomainsAndGroups: boolean;
	canManageTeamShared: boolean;
	canUseMail: boolean;
	canUseDrive: boolean;
	canCreatePublicLinks: boolean;
};

const PERMISSION_MATRIX: Record<WorkspaceRole, RolePermissions> = {
	primary_admin: {
		canManageSystem: true,
		canManageUsers: true,
		canManageDomainsAndGroups: true,
		canManageTeamShared: true,
		canUseMail: true,
		canUseDrive: true,
		canCreatePublicLinks: true,
	},
	admin: {
		canManageSystem: false,
		canManageUsers: true,
		canManageDomainsAndGroups: true,
		canManageTeamShared: true,
		canUseMail: true,
		canUseDrive: true,
		canCreatePublicLinks: true,
	},
	manager: {
		canManageSystem: false,
		canManageUsers: false,
		canManageDomainsAndGroups: false,
		canManageTeamShared: true,
		canUseMail: true,
		canUseDrive: true,
		canCreatePublicLinks: true,
	},
	user: {
		canManageSystem: false,
		canManageUsers: false,
		canManageDomainsAndGroups: false,
		canManageTeamShared: false,
		canUseMail: true,
		canUseDrive: true,
		canCreatePublicLinks: true,
	},
	guest: {
		canManageSystem: false,
		canManageUsers: false,
		canManageDomainsAndGroups: false,
		canManageTeamShared: false,
		canUseMail: false,
		canUseDrive: true,
		canCreatePublicLinks: false,
	},
};

export function resolveWorkspaceRole(user: { role?: string | null; isPrimaryAdmin?: boolean | null }): WorkspaceRole {
	if (user.isPrimaryAdmin) return "primary_admin";
	const raw = (user.role ?? "user").toLowerCase();
	if (raw === "admin") return "admin";
	if (raw === "manager") return "manager";
	if (raw === "guest") return "guest";
	return "user";
}

export function getRolePermissions(role: WorkspaceRole): RolePermissions {
	return PERMISSION_MATRIX[role];
}

export function mapOidcGroupsToRole(
	groups: string[],
	mapping: { adminGroup?: string; managerGroup?: string; guestGroup?: string },
): Exclude<WorkspaceRole, "primary_admin"> {
	const normalized = new Set(groups.map((g) => g.trim().toLowerCase()).filter(Boolean));
	if (mapping.adminGroup && normalized.has(mapping.adminGroup.trim().toLowerCase())) return "admin";
	if (mapping.managerGroup && normalized.has(mapping.managerGroup.trim().toLowerCase())) return "manager";
	if (mapping.guestGroup && normalized.has(mapping.guestGroup.trim().toLowerCase())) return "guest";
	return "user";
}

/** Maps 5-tier workspace role to the existing Mailflare `users.role` column value. */
export function toStoredUserRole(role: Exclude<WorkspaceRole, "primary_admin">): "admin" | "user" {
	return role === "admin" ? "admin" : "user";
}
