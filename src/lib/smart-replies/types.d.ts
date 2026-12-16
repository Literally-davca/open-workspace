export type SmartReplyInput = {
	subject: string | null;
	fromAddr: string;
	/** Plain-text body of the incoming message (already stripped of HTML). */
	bodyText: string;
	/** UI language code ("cs", "en", …); the reply still follows the message's language. */
	language?: string | null;
};

export type SmartReplyErrorCode = "disabled" | "not_configured" | "rate_limited" | "empty";
