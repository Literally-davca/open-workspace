"use client";

export type ActiveEditorSnapshot =
	| {
			kind: "sheet";
			fileId: string;
			title: string;
			sheetName: string;
			sheetId: string;
			selectionRange: string;
			selectionValues: (string | number | boolean | null)[][];
			existingCharts: Array<{ id: string; title: string; type: string; range: string }>;
	  }
	| {
			kind: "doc";
			fileId: string;
			title: string;
			selectedText: string;
			headings: Array<{ level: number; text: string }>;
	  }
	| {
			kind: "slide";
			fileId: string;
			title: string;
			activeSlideIndex: number;
			slideTitle: string;
			slideBody: string;
	  };

export type EditorClientAction =
	| {
			type: "create_chart";
			title: string;
			chartType: "bar" | "line" | "pie";
			range: string;
			sheetId?: string;
	  }
	| {
			type: "insert_link";
			url: string;
			label: string;
			fileId?: string;
			targetFragment?: string;
			targetLabel?: string;
	  }
	| {
			type: "insert_image";
			url: string;
			alt: string;
			placement?: "in-cell" | "floating";
	  }
	| {
			type: "format_selection";
			bold?: boolean;
			italic?: boolean;
			color?: string;
			headingLevel?: number;
	  }
	| {
			type: "replace_content";
			text?: string;
			cells?: Array<{ a1: string; value: string | number }>;
	  };

export type EditorActionHandler = (action: EditorClientAction) => { ok: boolean; undo?: () => void; message?: string };

let currentSnapshot: ActiveEditorSnapshot | null = null;
let currentHandler: EditorActionHandler | null = null;
const undoRegistry = new Map<string, () => void>();
const listeners = new Set<() => void>();

function notify() {
	for (const fn of listeners) fn();
}

export function subscribeActiveEditor(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function getActiveEditorSnapshot(): ActiveEditorSnapshot | null {
	return currentSnapshot;
}

export function registerActiveEditor(
	snapshot: ActiveEditorSnapshot | null,
	handler?: EditorActionHandler | null,
) {
	currentSnapshot = snapshot;
	if (handler !== undefined) currentHandler = handler;
	notify();
}

export function unregisterActiveEditor(fileId: string) {
	if (currentSnapshot?.fileId === fileId) {
		currentSnapshot = null;
		currentHandler = null;
		notify();
	}
}

export function dispatchEditorAction(actionId: string, action: EditorClientAction): { ok: boolean; canUndo: boolean; message?: string } {
	if (!currentHandler) {
		return { ok: false, canUndo: false, message: "No active editor is open" };
	}
	const result = currentHandler(action);
	if (result.ok && result.undo) {
		undoRegistry.set(actionId, result.undo);
		if (undoRegistry.size > 30) {
			const oldest = undoRegistry.keys().next().value;
			if (oldest) undoRegistry.delete(oldest);
		}
	}
	return { ok: result.ok, canUndo: Boolean(result.undo), message: result.message };
}

export function undoEditorAction(actionId: string): boolean {
	const fn = undoRegistry.get(actionId);
	if (!fn) return false;
	undoRegistry.delete(actionId);
	fn();
	return true;
}
