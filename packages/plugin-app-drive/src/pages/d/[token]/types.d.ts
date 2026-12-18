export type PublicDriveItem = { id: string; kind: "file" | "folder"; name: string; size: number; contentType: string; updatedAt: string };
export type PublicDriveListing = {
	item: PublicDriveItem;
	items: PublicDriveItem[];
	path: { id: string; name: string }[];
	permission?: "view" | "download" | "edit";
	canDownload?: boolean;
	canEdit?: boolean;
	expiresAt?: string | null;
	/** Native file with its editor module on: where it opens, and whether this link may edit it. */
	editor?: { kind: "doc" | "sheet" | "slide"; url: string; canEdit: boolean } | null;
};
