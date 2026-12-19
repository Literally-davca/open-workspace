import type { MouseEvent } from "react";
import type { CalendarEvent } from "./calendar/types";

export type UpcomingSidebarProps = {
	events?: CalendarEvent[];
	onSelect?: (event: CalendarEvent) => void;
	onEventContextMenu?: (event: CalendarEvent, mouseEvent: MouseEvent) => void;
	/** Render only the list, for the mobile menu drawer. */
	drawer?: boolean;
	/** Refetch (keeping the current list on screen) when this value changes. */
	refreshKey?: unknown;
};
