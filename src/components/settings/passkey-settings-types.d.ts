export type PasskeySummary = {
	id: string;
	name: string;
	createdAt: string;
	lastUsedAt: string | null;
	backedUp: boolean;
	deviceType: string;
	aaguid: string | null;
};

export type SecurityStatus = {
	passwordSet: boolean;
	requireSecondFactor: boolean;
	totpEnabled: boolean;
	recoveryCodesLeft: number;
	passkeys: PasskeySummary[];
	/** False when the server has no TOTP encryption key; enrolment is refused. */
	totpEncryptionReady?: boolean;
	/** Administrator-enforced 2FA state for this account. */
	mfaPolicy?: {
		enforcement: "off" | "admins" | "all";
		state: "not-covered" | "satisfied" | "grace" | "setup-required";
		deadline: string | null;
	};
	error?: unknown;
};

export type StepUpResponse = {
	stepUpToken?: string;
	error?: string;
	code?: string;
};

export type PasskeyOptionsResponse = {
	options?: unknown;
	ceremonyToken?: string;
	error?: string;
	code?: string;
};

export type PasskeyAddResponse = {
	ok?: boolean;
	passkey?: { id: string; name: string; createdAt: string };
	error?: string;
	code?: string;
};

export type PasskeyCheckResponse = {
	ok?: boolean;
	passkeyId?: string;
	error?: string;
	code?: string;
};

export type RemovePasswordResponse = {
	ok?: boolean;
	error?: string;
	code?: string;
};
