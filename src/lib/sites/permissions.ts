/**
 * OpenSites roles and visibility (pure, no imports so node:test can load it
 * directly).
 *
 * Roles mirror the Drive sharing pattern: the owner manages everything
 * (visibility, slug, members, domains, deletion, unpublishing), editors
 * edit pages and publish, viewers only read the draft. Visibility is a
 * property of the published snapshot: "public" serves anyone, "internal"
 * serves any signed-in workspace account and nobody else — an unpublished
 * site serves nobody, whatever its visibility says.
 */

export type SiteRole = "owner" | "editor" | "viewer";
export type SiteVisibility = "internal" | "public";

const ROLE_RANK: Record<SiteRole, number> = { viewer: 1, editor: 2, owner: 3 };

export function isSiteRole(value: unknown): value is SiteRole {
	return value === "owner" || value === "editor" || value === "viewer";
}

/** Member roles an owner may grant; ownership itself is never granted. */
export function isGrantableSiteRole(value: unknown): value is "editor" | "viewer" {
	return value === "editor" || value === "viewer";
}

export function siteRoleAtLeast(role: SiteRole | null | undefined, minimum: SiteRole): boolean {
	return !!role && ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export const canViewSiteDraft = (role: SiteRole | null | undefined) => siteRoleAtLeast(role, "viewer");
export const canEditSite = (role: SiteRole | null | undefined) => siteRoleAtLeast(role, "editor");
export const canPublishSite = (role: SiteRole | null | undefined) => siteRoleAtLeast(role, "editor");
export const canManageSite = (role: SiteRole | null | undefined) => role === "owner";

/**
 * Whether a published snapshot may be served to this visitor. Fail-closed:
 * no snapshot (never published / unpublished) serves nobody, internal
 * serves signed-in accounts only.
 */
export function canAccessPublishedSite(input: {
	visibility: SiteVisibility;
	published: boolean;
	signedIn: boolean;
}): boolean {
	if (!input.published) return false;
	if (input.visibility === "public") return true;
	return input.signedIn;
}
