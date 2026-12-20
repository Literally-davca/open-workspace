/*
 * OpenGuard enforcement hooks for the send/share/post paths.
 *
 * Contract for callers (mail send, Drive share-link creation, Chat post):
 * - Module off or no matching rules: returns { decision: "allow" } and the
 *   caller proceeds exactly as before. Guard never changes behaviour until
 *   an admin enables the module and adds rules.
 * - monitor: incident recorded, caller proceeds.
 * - warn: incident recorded, decision "warn" returned; callers whose API can
 *   surface a warning do so, the others proceed (documented per hook).
 * - block / quarantine: throws GuardBlockedError before anything is stored
 *   or delivered; the incident is already recorded.
 * - Internal guard errors fail open (logged): a DLP bug must not take mail
 *   down. The one deliberate fail-closed case is unscannable content under
 *   an explicit block/quarantine rule (see scanGuardFile).
 */

import { isWorkspaceModuleEnabled } from "@/lib/workspace/modules";
import type { GuardScanScope } from "./core";
import type { GuardActor, GuardScanResult } from "./service";

// The scan service (and its OCR/pdf chain) loads lazily: mail send, Drive
// sharing and Chat import this module on hot paths, and test bundles that
// reach those paths must not pull pdf-lib in statically.
const loadService = () => import("./service");

export class GuardBlockedError extends Error {
	constructor(
		message: string,
		readonly result: GuardScanResult,
	) {
		super(message);
		this.name = "GuardBlockedError";
	}
}

const ALLOW: GuardScanResult = {
	decision: "allow",
	matches: [],
	truncated: false,
	extractionStatus: "scanned",
	incidentIds: [],
};

async function guardEnabled(env: CloudflareEnv): Promise<boolean> {
	// NOTE for integration: "guard" is added to WorkspaceModuleId by the
	// coordinator; until then this literal is the one expected tsc error.
	return isWorkspaceModuleEnabled(env.DB, "guard").catch(() => false);
}

function blockedMessage(result: GuardScanResult): string {
	const names = result.matches.map((match) => match.ruleName).join(", ");
	return result.extractionStatus.startsWith("skipped")
		? "Blocked by OpenGuard: this content could not be scanned (OCR profile not configured) and a block rule applies."
		: `Blocked by OpenGuard rule${names ? `: ${names}` : ""}.`;
}

async function enforce(result: GuardScanResult): Promise<GuardScanResult> {
	if (result.decision === "block" || result.decision === "quarantine") {
		throw new GuardBlockedError(blockedMessage(result), result);
	}
	return result;
}

/** Scans outbound text (mail subject+body, chat message, form response). */
export async function enforceGuardText(
	env: CloudflareEnv,
	input: { actor: GuardActor; scope: GuardScanScope; text: string; sourceRef?: string },
): Promise<GuardScanResult> {
	if (!(await guardEnabled(env))) return ALLOW;
	try {
		const { scanGuardText } = await loadService();
		return await enforce(await scanGuardText(env, { ...input, record: true }));
	} catch (error) {
		if (error instanceof GuardBlockedError) throw error;
		console.error("OpenGuard text scan failed; allowing", error);
		return ALLOW;
	}
}

/** Scans file bytes (Drive share, mail attachment) incl. the OCR chain. */
export async function enforceGuardFile(
	env: CloudflareEnv,
	input: {
		actor: GuardActor;
		scope: GuardScanScope;
		bytes: Uint8Array;
		contentType: string;
		name: string;
		sourceRef?: string;
	},
): Promise<GuardScanResult> {
	if (!(await guardEnabled(env))) return ALLOW;
	try {
		const { scanGuardFile } = await loadService();
		return await enforce(await scanGuardFile(env, { ...input, record: true }));
	} catch (error) {
		if (error instanceof GuardBlockedError) throw error;
		console.error("OpenGuard file scan failed; allowing", error);
		return ALLOW;
	}
}

/** Content that cannot be scanned at this hook (folder, oversized file). */
export async function enforceGuardUnscannable(
	env: CloudflareEnv,
	input: { actor: GuardActor; scope: GuardScanScope; sourceRef?: string; extractionStatus: string },
): Promise<GuardScanResult> {
	if (!(await guardEnabled(env))) return ALLOW;
	try {
		const { scanGuardUnscannable } = await loadService();
		return await enforce(await scanGuardUnscannable(env, { ...input, record: true }));
	} catch (error) {
		if (error instanceof GuardBlockedError) throw error;
		console.error("OpenGuard unscannable check failed; allowing", error);
		return ALLOW;
	}
}
