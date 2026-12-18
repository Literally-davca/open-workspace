"use client";

import { Node as TiptapNode, mergeAttributes } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { SheetChartView } from "@/components/workspace/sheet-chart-view";
import { parseWrapMode, ResizableMediaFrame } from "@/components/workspace/resizable-media-frame";
import type { SheetChart, SheetChartType } from "@/lib/workspace/sheets-charts";

export type InlineChartSpec = {
	id: string;
	title: string;
	chartType: SheetChartType;
	labels: string[];
	values: number[];
	seriesName?: string;
	widthPx?: number | null;
};

export function buildSnapshotFromInlineChart(spec: InlineChartSpec): {
	chart: SheetChart;
	snapshot: Record<string, unknown>;
} {
	const cellData: Record<number, Record<number, { v: string | number }>> = {
		0: { 0: { v: "Kategorie" }, 1: { v: spec.seriesName || "Hodnota" } },
	};
	spec.labels.forEach((label, idx) => {
		cellData[idx + 1] = {
			0: { v: label },
			1: { v: Number.isFinite(spec.values[idx]) ? spec.values[idx] : 0 },
		};
	});
	const chart: SheetChart = {
		id: spec.id || "inline-chart",
		title: spec.title || "Graf",
		type: spec.chartType || "bar",
		sheetId: "inline",
		range: {
			startRow: 0,
			startCol: 0,
			endRow: Math.max(1, spec.labels.length),
			endCol: 1,
		},
	};
	const snapshot = {
		sheetOrder: ["inline"],
		sheets: { inline: { id: "inline", name: "Data", cellData } },
	};
	return { chart, snapshot };
}

function InlineChartNodeView({ node, editor, selected, updateAttributes, deleteNode }: NodeViewProps) {
	let labels: string[] = ["Q1", "Q2", "Q3", "Q4"];
	let values: number[] = [12, 19, 15, 25];
	try {
		const parsedLabels = JSON.parse(String(node.attrs.labelsJson || "[]"));
		const parsedValues = JSON.parse(String(node.attrs.valuesJson || "[]"));
		if (Array.isArray(parsedLabels) && parsedLabels.length) labels = parsedLabels.map(String);
		if (Array.isArray(parsedValues) && parsedValues.length) values = parsedValues.map(Number);
	} catch {
		// keep defaults
	}

	const spec: InlineChartSpec = {
		id: String(node.attrs.chartId || "inline"),
		title: String(node.attrs.title || "Graf"),
		chartType: (node.attrs.chartType === "line" || node.attrs.chartType === "pie" ? node.attrs.chartType : "bar") as SheetChartType,
		labels,
		values,
		seriesName: String(node.attrs.seriesName || "Hodnota"),
	};
	const { chart, snapshot } = buildSnapshotFromInlineChart(spec);

	return (
		<NodeViewWrapper>
			<ResizableMediaFrame
				editable={editor.isEditable}
				selected={selected}
				widthPx={node.attrs.widthPx ? Number(node.attrs.widthPx) : 480}
				wrapMode={parseWrapMode(node.attrs.wrapMode)}
				offsetX={Number(node.attrs.offsetX ?? 0)}
				offsetY={Number(node.attrs.offsetY ?? 0)}
				onChange={(patch) => updateAttributes(patch)}
				onDelete={editor.isEditable ? deleteNode : undefined}
			>
				<div className="rounded-xl border border-line bg-surface p-3 shadow-2xs">
					<SheetChartView chart={chart} snapshot={snapshot} />
				</div>
			</ResizableMediaFrame>
		</NodeViewWrapper>
	);
}

export const InlineChartNode = TiptapNode.create({
	name: "inlineChart",
	group: "block",
	atom: true,
	selectable: true,
	draggable: true,

	addAttributes() {
		return {
			chartId: { default: "" },
			title: { default: "Graf" },
			chartType: { default: "bar" },
			seriesName: { default: "Hodnota" },
			labelsJson: { default: '["Q1","Q2","Q3","Q4"]' },
			valuesJson: { default: "[12,19,15,25]" },
			widthPx: { default: 480 },
			wrapMode: { default: "inline" },
			offsetX: { default: 0 },
			offsetY: { default: 0 },
		};
	},

	parseHTML() {
		return [
			{
				tag: "div[data-ow-inline-chart]",
				getAttrs: (el) => {
					const e = el as HTMLElement;
					return {
						chartId: e.getAttribute("data-chart-id") || "",
						title: e.getAttribute("data-title") || "Graf",
						chartType: e.getAttribute("data-chart-type") || "bar",
						seriesName: e.getAttribute("data-series-name") || "Hodnota",
						labelsJson: e.getAttribute("data-labels") || '["Q1","Q2","Q3","Q4"]',
						valuesJson: e.getAttribute("data-values") || "[12,19,15,25]",
						widthPx: Number(e.getAttribute("data-ow-width")) || 480,
						wrapMode: e.getAttribute("data-ow-wrap") || "inline",
						offsetX: Number(e.getAttribute("data-ow-x")) || 0,
						offsetY: Number(e.getAttribute("data-ow-y")) || 0,
					};
				},
			},
		];
	},

	renderHTML({ HTMLAttributes }) {
		return [
			"div",
			mergeAttributes({
				"data-ow-inline-chart": "true",
				"data-chart-id": HTMLAttributes.chartId,
				"data-title": HTMLAttributes.title,
				"data-chart-type": HTMLAttributes.chartType,
				"data-series-name": HTMLAttributes.seriesName,
				"data-labels": HTMLAttributes.labelsJson,
				"data-values": HTMLAttributes.valuesJson,
				"data-ow-width": HTMLAttributes.widthPx ?? "",
				"data-ow-wrap": HTMLAttributes.wrapMode ?? "inline",
				"data-ow-x": HTMLAttributes.offsetX ?? 0,
				"data-ow-y": HTMLAttributes.offsetY ?? 0,
			}),
			`[Graf: ${String(HTMLAttributes.title || "Graf")}]`,
		];
	},

	addNodeView() {
		return ReactNodeViewRenderer(InlineChartNodeView);
	},
});
