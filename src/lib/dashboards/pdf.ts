/*
 * Minimal PDF export for a dashboard: the same text the e-mail report
 * carries, laid out as plain pages with @cantoo/pdf-lib (already a
 * dependency for the PDF tools). Standard Helvetica has no Czech
 * diacritics, so text is folded to Latin-1 for the PDF only — CSV and
 * mail keep the original.
 */

import { dashboardReportText, type DashboardWidget, type WidgetData } from "./core";

const fold = (text: string): string =>
	text
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^\x20-\x7e]/g, "?");

export async function dashboardToPdf(
	dashboardName: string,
	widgets: DashboardWidget[],
	data: WidgetData[],
): Promise<Uint8Array> {
	const { PDFDocument, StandardFonts, rgb } = await import("@cantoo/pdf-lib");
	const document = await PDFDocument.create();
	const font = await document.embedFont(StandardFonts.Helvetica);
	const bold = await document.embedFont(StandardFonts.HelveticaBold);
	const lines = dashboardReportText(dashboardName, widgets, data).split("\n");
	let page = document.addPage([595, 842]); // A4
	let y = 800;
	for (const [index, raw] of lines.entries()) {
		if (y < 50) {
			page = document.addPage([595, 842]);
			y = 800;
		}
		const isTitle = index === 0;
		const isHeading = raw.startsWith("## ");
		const text = fold(isHeading ? raw.slice(3) : raw).slice(0, 110);
		if (text) {
			page.drawText(text, {
				x: 48,
				y,
				size: isTitle ? 16 : isHeading ? 12 : 10,
				font: isTitle || isHeading ? bold : font,
				color: rgb(0.1, 0.1, 0.12),
			});
		}
		y -= isTitle ? 26 : isHeading ? 20 : 14;
	}
	return document.save();
}
