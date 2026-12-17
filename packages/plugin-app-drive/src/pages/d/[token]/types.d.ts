export type PublicDriveItem = { id: string; kind: "file" | "folder"; name: string; size: number; contentType: string; updatedAt: string };
export type PublicDriveListing = {
	item: PublicDriveItem;
	items: PublicDriveItem[];
	path: { id: string; name: string }[];
	permission?: "view" | "download" | "edit";
	canDownload?: boolean;
	canEdit?: boolean;
	expiresAt?: string | null;
};
