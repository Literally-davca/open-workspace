import type { BackupTableGroupId, DatabaseBackupTable } from "./types";
import { groupOfAppTable } from "./tables";
import { appOwnedTables } from "@/lib/plugins/owned-tables-utils";
import { listBackupTables } from "./tables";

const CORE_TABLE_GROUPS: { id: BackupTableGroupId; label: string; tables: DatabaseBackupTable[] }[] = [
	{ id: "accounts", label: "Accounts and mailboxes", tables: ["users", "user_compose_preferences", "domains", "primary_domain", "domain_tracking_hosts", "email_suppressions", "domain_deliverability", "mailboxes", "mailbox_access", "mailbox_aliases", "contacts", "contact_details", "dav_collections", "dav_cards", "api_keys", "mcp_key_mailboxes", "sessions", "password_reset_tokens", "mfa_recovery_codes", "login_challenges", "passkey_credentials", "ep_account_merges"] },
	{ id: "mail", label: "Mail and related data", tables: ["folders", "conversation_labels", "mailbox_promotion_settings", "mailbox_sender_preferences", "messages", "message_attachments", "shared_attachment_links", "outbound_jobs", "message_tracking", "message_opens", "follow_ups", "conversation_notes", "email_templates", "calendar_events", "dav_calendar_objects", "calendar_event_overrides", "calendar_occurrence_responses", "calendar_invite_tombstones", "booking_events", "booking_confirmation_templates", "bookings", "auto_reply_deliveries", "spam_token_stats", "spam_reputation", "spam_feedback"] },
	{ id: "automation", label: "Routing and webhooks", tables: ["routing_rules", "webhooks", "webhook_deliveries"] },
	{ id: "assistant", label: "Assistant and AI usage", tables: ["mailbox_agent_settings", "agent_conversations", "agent_chat_messages", "mcp_credentials", "agent_jobs", "agent_draft_metadata", "agent_send_approvals", "ai_usage", "ep_rag_settings", "ep_rag_consents", "ep_rag_sources", "ep_rag_documents", "ep_rag_chunks", "ep_ai_memories", "ep_ai_assistant_preferences", "ep_ai_memory_consents", "ep_ai_memory_policy", "ep_ai_memory_audit", "ep_ai_memory_extraction_state", "ep_ai_memory_extraction_seen", "ep_agent_writing_profiles", "ep_agent_recipient_rules", "ep_agent_choices", "ep_agent_choice_audit"] },
	{ id: "drive", label: "Drive uploads and shares", tables: ["drive_items", "drive_upload_parts", "drive_shares"] },
	{ id: "workspace", label: "Workspace apps (Keep, Tasks, Forms, Chat, shared drives)", tables: ["ep_chat_rooms", "ep_chat_members", "ep_chat_messages", "ep_chat_reactions", "ep_drive_activity", "ep_drive_comments", "ep_drive_suggestions", "ep_drive_encryption_settings", "ep_drive_stars", "ep_drive_versions", "ep_drive_version_settings", "ep_drive_version_user_settings", "ep_drive_labels", "ep_drive_label_items", "ep_feature_flags", "ep_forms", "ep_form_responses", "ep_sites", "ep_sites_pages", "ep_sites_members", "ep_sites_versions", "ep_sites_domains", "ep_keep_notes", "ep_mail_groups", "ep_mail_group_members", "ep_mail_preferences", "ep_mail_templates", "ep_oidc_settings", "ep_oidc_identities", "ep_scan_settings", "ep_scan_results", "ep_shared_contacts", "ep_shared_drives", "ep_shared_drive_members", "ep_task_lists", "ep_tasks", "ep_task_plans", "ep_task_plan_members", "ep_task_buckets", "ep_task_labels", "ep_task_planner", "ep_task_my_day", "ep_task_mail_links", "ep_team_calendars", "ep_team_calendar_members", "ep_thread_assignments", "ep_user_quotas", "ep_user_theme_preferences", "ep_workspace_modules", "ep_workspace_templates", "ep_automate_flows", "ep_automate_flow_shares", "ep_automate_runs", "ep_automate_approvals", "ep_automate_artifacts", "ep_automate_events", "ep_mind_maps", "ep_sign_requests", "ep_sign_signers", "ep_sign_fields", "ep_sign_events", "ep_sign_attempts", "ep_guard_rules", "ep_guard_incidents", "ep_vault_policies", "ep_vault_holds", "ep_vault_items", "ep_vault_exports", "ep_market_addons", "ep_market_installs", "ep_drive_text_settings", "ep_drive_text_index", "ep_external_storage_settings", "ep_external_mounts", "ep_tables_bases", "ep_tables_members", "ep_tables_tables", "ep_tables_fields", "ep_tables_views", "ep_tables_records", "ep_dashboards", "ep_dashboard_widgets", "ep_dashboard_members", "ep_dashboard_reports", "ep_crm_companies", "ep_crm_contacts", "ep_crm_deals", "ep_crm_tickets", "ep_crm_activities", "ep_accounting_settings", "ep_accounting_access", "ep_accounting_partners", "ep_accounting_invoices", "ep_accounting_transactions", "ep_warehouse_warehouses", "ep_warehouse_locations", "ep_warehouse_items", "ep_warehouse_stock", "ep_warehouse_movements", "ep_warehouse_transfers", "ep_warehouse_transfer_lines", "ep_warehouse_stocktakes", "ep_warehouse_stocktake_lines", "ep_warehouse_members", "ep_warehouse_crm_links", "ep_module_access", "ep_user_apps_menu", "ep_assistant_tool_policies", "ep_user_ai_providers", "ep_workspace_preferences"] },	{ id: "system", label: "App settings and history", tables: ["audit_logs", "backup_settings", "backups", "app_settings", "deliverability_reports", "dmarc_daily_stats", "tls_daily_stats", "deliverability_alerts", "license_settings", "plugin_states", "plugin_records", "meeting_links"] },
];

/** The core groups plus, in the group named for its app, every table an app claims in its manifest. */
export const BACKUP_TABLE_GROUPS: { id: BackupTableGroupId; label: string; tables: DatabaseBackupTable[] }[] = (() => {
	const owned = appOwnedTables();
	const backed = listBackupTables(owned);
	return CORE_TABLE_GROUPS.map((group) => ({
		...group,
		// The core lists keep the tables no app owns; an app's tables come from its manifest.
		tables: [...group.tables.filter((table) => !owned.has(table) && backed.includes(table)), ...backed.filter((table) => groupOfAppTable(table) === group.id)],
	}));
})();

export function getSelectedBackupTables(excludedGroups: BackupTableGroupId[]): Set<DatabaseBackupTable> {
	const excluded = new Set(excludedGroups);
	return new Set(BACKUP_TABLE_GROUPS.filter((group) => !excluded.has(group.id)).flatMap((group) => group.tables));
}

export function parseExcludedBackupTableGroups(value: string): BackupTableGroupId[] {
	try {
		const parsed: unknown = JSON.parse(value);
		if (!Array.isArray(parsed)) return [];
		const known = new Set(BACKUP_TABLE_GROUPS.map((group) => group.id));
		return parsed.filter((group): group is BackupTableGroupId => typeof group === "string" && known.has(group as BackupTableGroupId));
	} catch {
		return [];
	}
}
