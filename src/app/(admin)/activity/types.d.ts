export type AuditLogRow = {
	id: string;
	action: string;
	category: string;
	metadata: Record<string, string | number | boolean | null | string[]>;
	createdAt: string;
	actorUserId: string | null;
	actorEmail: string | null;
	targetUserId: string | null;
	targetEmail: string | null;
};

export type AuditLogPage = {
	auditLogs: AuditLogRow[];
	total: number;
	page: number;
	pageSize: number;
	actions: string[];
	retentionDays: number;
};

export type AuditFilters = {
	user: string;
	category: string;
	action: string;
	from: string;
	to: string;
	page: number;
};
