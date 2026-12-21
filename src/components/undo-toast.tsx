"use client";

import toast from "react-hot-toast";

/** Toast with an Undo button, for soft deletes (trash/archive) that can be taken back. */
export function showUndoToast(message: string, undoLabel: string, onUndo: () => void) {
	toast(
		(toastItem) => (
			<span className="flex items-center gap-3 text-sm">
				{message}
				<button
					type="button"
					onClick={() => {
						toast.dismiss(toastItem.id);
						onUndo();
					}}
					className="shrink-0 font-medium text-blue-600 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
				>
					{undoLabel}
				</button>
			</span>
		),
		{ duration: 8000 },
	);
}
