// Workspace modules default to Drive only (src/lib/workspace/modules.ts), and app
// routes/DAV areas answer 404 while their module is off. Tests that exercise an
// app therefore seed every module on, the way an admin who enabled them would.
export const ENABLE_ALL_MODULES_SQL = `
	CREATE TABLE IF NOT EXISTS ep_workspace_modules (module_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, updated_at BIGINT NOT NULL);
	INSERT OR REPLACE INTO ep_workspace_modules (module_id, enabled, updated_at) VALUES
		('drive', 1, 1), ('mail', 1, 1), ('docs', 1, 1), ('sheets', 1, 1), ('slides', 1, 1),
		('calendar', 1, 1), ('contacts', 1, 1), ('meet', 1, 1), ('chat', 1, 1), ('forms', 1, 1),
		('keep', 1, 1), ('tasks', 1, 1), ('booking', 1, 1), ('sign', 1, 1), ('guard', 1, 1), ('vault', 1, 1), ('market', 1, 1), ('tables', 1, 1), ('dashboards', 1, 1), ('crm', 1, 1), ('accounting', 1, 1), ('warehouse', 1, 1), ('sites', 1, 1), ('mind', 1, 1), ('automate', 1, 1), ('pdfcraft', 1, 1), ('figcraft', 1, 1),
		('photocraft', 1, 1), ('vectorcraft', 1, 1), ('designcraft', 1, 1);
`;
