export type PasskeyLoginOptions = {
	options?: unknown;
	ceremonyToken?: string;
	error?: string;
	code?: string;
};

export type LoginResult = {
	token?: string;
	redirect?: string;
	error?: string;
	code?: string;
	/** Password accepted; a second factor is still needed. */
	mfaRequired?: boolean;
	challengeToken?: string;
	/** Factors this account can finish the challenge with. */
	methods?: string[];
	method?: string;
	/** Password accepted, but enforced-2FA grace ran out: enrol before a session exists. */
	mfaSetupRequired?: boolean;
	deadline?: string;
	/** Enrolled during this sign-in; shown once. */
	recoveryCodes?: string[];
	/** Enforced 2FA grace deadline while still inside the window. */
	mfaGraceDeadline?: string;
};
