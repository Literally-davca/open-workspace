import type { driveItems } from "@/db/schema";

export type DriveRow = typeof driveItems.$inferSelect;
/** The columns a listing needs; listing queries select only these instead of the whole row. */
export type DriveListRow = Pick<DriveRow, "id" | "kind" | "name" | "size" | "contentType" | "parentId" | "ownerId" | "linkToken" | "trashedAt" | "createdAt" | "updatedAt">;
export type DriveRole = "owner" | "edit" | "comment" | "view";
export type DriveShareRole = "view" | "comment" | "edit";

export type DriveItemDto = {
	id: string;
	kind: "file" | "folder";
	name: string;
	size: number;
	contentType: string;
	parentId: string | null;
	ownerId: string;
	ownerName: string;
	ownerHasAvatar: boolean;
	role: DriveRole;
	shared: boolean;
	linkToken: string | null;
	trashedAt: string | null;
	createdAt: string;
	updatedAt: string;
	/** The signed-in user's own labels on this item, when the listing resolved them. */
	labels?: { id: string; name: string; color: string }[];
	/** Full-text search snippet around the match, when the listing is a content search. */
	contentSnippet?: string;
	/** Set for files that come from an email rather than from Drive. */
	source?: { messageId: string; subject: string; direction: "inbound" | "outbound"; canDelete: boolean };
};

export type DriveCrumb = { id: string; name: string };

export type DriveShareDto = { id: string; userId: string; name: string; email: string; role: DriveShareRole; hasAvatar?: boolean; inherited?: boolean };

/** An upload that was started and not finished; it already counts against the owner's storage. */
export type DrivePendingUpload = { id: string; name: string; size: number; folder: string | null; createdAt: string };

export type DriveShareLinkPermission = "view" | "download" | "edit";

/** A public share link as its owner sees it; the token itself is only returned at creation. */
export type DriveShareLinkDto = {
	id: string;
	itemId: string;
	itemName: string | null;
	itemKind: string | null;
	label: string;
	permission: DriveShareLinkPermission;
	hasPassword: boolean;
	expiresAt: string | null;
	maxViews: number | null;
	maxDownloads: number | null;
	viewCount: number;
	downloadCount: number;
	revokedAt: string | null;
	lastAccessedAt: string | null;
	createdAt: string;
	status: "active" | "expired" | "revoked" | "exhausted";
};
