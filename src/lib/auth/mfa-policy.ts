import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { appSettings } from "@/db/schema";

/*
 * Administrator-enforced two-factor authentication.
 *
 * The policy lives on the singleton app_settings row: who it applies to
 * ("off" | "admins" | "all"), how many grace days a covered account without
 * any second factor gets, and when enforcement was (last) switched on. The
 * grace deadline for an account is graceDays after the later of the policy
 * start and the account's creation, so new accounts get the same runway.
 *
 * Enforcement is evaluated at password sign-in (passkey sign-in already is a
 * second factor): inside grace the sign-in succeeds and reports the
 * deadline; past it, no session is issued until the account enrols a TOTP
 * authenticator through the restricted setup flow. Covered accounts also
 * cannot remove their last factor or switch the requirement off.
 */

export type MfaEnforcement = "off" | "admins" | "all";

export type MfaPolicy = {
	enforcement: MfaEnforcement;
	graceDays: number;
	/** When enforcement was switched on (or last changed mode); null while off. */
	enforcedSince: Date | null;
};

export const MFA_POLICY_DEFAULT: MfaPolicy = { enforcement: "off", graceDays: 14, enforcedSince: null };
export const MFA_GRACE_DAYS_MAX = 90;

const SETTINGS_ID = "default";
const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeMfaPolicy(raw: {
	mfaEnforcement?: string | null;
	mfaGraceDays?: number | null;
	mfaEnforcedSince?: Date | null;
} | null | undefined): MfaPolicy {
	const enforcement: MfaEnforcement =
		raw?.mfaEnforcement === "admins" || raw?.mfaEnforcement === "all" ? raw.mfaEnforcement : "off";
	const graceDays = Number.isFinite(raw?.mfaGraceDays)
		? Math.min(MFA_GRACE_DAYS_MAX, Math.max(0, Math.floor(raw!.mfaGraceDays!)))
		: MFA_POLICY_DEFAULT.graceDays;
	return {
		enforcement,
		graceDays,
		enforcedSince: enforcement === "off" ? null : (raw?.mfaEnforcedSince ?? null),
	};
}

export async function getMfaPolicy(env: CloudflareEnv): Promise<MfaPolicy> {
	try {
		const [row] = await getDb(env)
			.select({
				mfaEnforcement: appSettings.mfaEnforcement,
				mfaGraceDays: appSettings.mfaGraceDays,
				mfaEnforcedSince: appSettings.mfaEnforcedSince,
			})
			.from(appSettings)
			.where(eq(appSettings.id, SETTINGS_ID))
			.limit(1);
		return normalizeMfaPolicy(row);
	} catch {
		// A database that has not run the policy migration yet has no policy;
		// the per-account requirement still applies on its own.
		return MFA_POLICY_DEFAULT;
	}
}

export async function setMfaPolicy(
	env: CloudflareEnv,
	input: { enforcement: MfaEnforcement; graceDays: number },
	now: Date = new Date(),
): Promise<MfaPolicy> {
	const current = await getMfaPolicy(env);
	const graceDays = Math.min(MFA_GRACE_DAYS_MAX, Math.max(0, Math.floor(input.graceDays)));
	// The grace clock restarts only when enforcement is switched on or widens
	// to a new group; merely retuning the grace length keeps the original
	// start so deadlines move predictably instead of resetting for everyone.
	const widens =
		input.enforcement !== "off" &&
		(current.enforcement === "off" || (current.enforcement === "admins" && input.enforcement === "all"));
	const enforcedSince = input.enforcement === "off" ? null : widens || !current.enforcedSince ? now : current.enforcedSince;
	const set = {
		mfaEnforcement: input.enforcement,
		mfaGraceDays: graceDays,
		mfaEnforcedSince: enforcedSince,
		updatedAt: now,
	};
	await getDb(env)
		.insert(appSettings)
		.values({ id: SETTINGS_ID, ...set })
		.onConflictDoUpdate({ target: appSettings.id, set });
	return { enforcement: input.enforcement, graceDays, enforcedSince };
}

/** Whether the policy covers this account at all (before factor/grace checks). */
export function mfaPolicyApplies(policy: MfaPolicy, user: { role: string }): boolean {
	if (policy.enforcement === "all") return true;
	if (policy.enforcement === "admins") return user.role === "admin";
	return false;
}

export type MfaPolicyState =
	| { state: "not-covered" }
	| { state: "satisfied" }
	| { state: "grace"; deadline: Date }
	| { state: "setup-required"; deadline: Date };

/**
 * Where an account stands under the policy. `hasFactor` means a usable
 * second factor exists (confirmed TOTP or at least one passkey).
 */
export function evaluateMfaPolicy(
	policy: MfaPolicy,
	user: { role: string; createdAt: Date },
	hasFactor: boolean,
	now: Date = new Date(),
): MfaPolicyState {
	if (!mfaPolicyApplies(policy, user)) return { state: "not-covered" };
	if (hasFactor) return { state: "satisfied" };
	const start = Math.max(policy.enforcedSince?.getTime() ?? now.getTime(), user.createdAt.getTime());
	const deadline = new Date(start + policy.graceDays * DAY_MS);
	return now.getTime() <= deadline.getTime() ? { state: "grace", deadline } : { state: "setup-required", deadline };
}
