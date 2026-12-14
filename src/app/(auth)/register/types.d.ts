export type SetupStatus = {
	hasAdminAccount: boolean;
	requiresSetupToken?: boolean;
	hasPrimaryDomain: boolean;
	managesDns?: boolean;
	platform?: import("@/lib/domains/platform-types").DomainPlatform;
	primaryDomain?: { hostname: string; sendingRequested: boolean } | null;
	error?: string;
};

export type MailSetupMode = "external_smtp" | "integrated" | "api_provider";

export type MailVerifyCheck = {
	id: string;
	label: string;
	ok: boolean;
	severity: "required" | "warning";
	detail: string;
};

export type MailVerifyResult = {
	ok: boolean;
	mode: MailSetupMode;
	checks: MailVerifyCheck[];
	error?: string;
};

export type SetupRequirementCheck = {
	key: string;
	configured: boolean;
	message: string;
};

export type SetupPreparationResult = {
	checks?: SetupRequirementCheck[];
	migrated?: boolean;
	error?: string;
};

export type DomainPreflight = {
	hostname: string;
	zone: { id: string; name: string };
};

export type DomainSetupResult = {
	domain?: DomainPreflight;
	error?: string;
};

export type MxCheckResult = {
	hasExistingMx?: boolean;
	error?: string;
};

export type RegisterResult = {
	redirect?: string;
	error?: string;
	code?: "MX_RECORDS_CONFLICT" | "passkey_unavailable";
};
