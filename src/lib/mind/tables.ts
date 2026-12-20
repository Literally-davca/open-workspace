import { schemaDialect } from "@/db/dialect";
import { ensureOnce } from "@/lib/ensure-once";

/*
 * OpenMind table DDL, split from server.ts so the assistant tools can ensure
 * the tables without dragging NextResponse (next/server) into the tool
 * registry bundle that tests load outside Next.
 */

export async function ensureMindTables(db: D1Database): Promise<void> {
	await ensureOnce(db, "ep_mind_tables", async () => {
		const json = schemaDialect() === "mysql" ? "LONGTEXT" : "TEXT";
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_mind_maps (
					file_id VARCHAR(191) PRIMARY KEY,
					seq BIGINT NOT NULL DEFAULT 0,
					doc ${json} NOT NULL,
					drive_revision BIGINT NOT NULL DEFAULT -1,
					file_synced_seq BIGINT NOT NULL DEFAULT -1,
					updated_at BIGINT NOT NULL,
					updated_by VARCHAR(191)
				)`,
			)
			.run();
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_mind_ops (
					file_id VARCHAR(191) NOT NULL,
					seq BIGINT NOT NULL,
					op_id VARCHAR(191) NOT NULL,
					user_id VARCHAR(191) NOT NULL,
					op ${json} NOT NULL,
					created_at BIGINT NOT NULL,
					PRIMARY KEY (file_id, seq),
					UNIQUE (file_id, op_id)
				)`,
			)
			.run();
		await db
			.prepare(
				`CREATE TABLE IF NOT EXISTS ep_mind_presence (
					file_id VARCHAR(191) NOT NULL,
					user_id VARCHAR(191) NOT NULL,
					client_id VARCHAR(191) NOT NULL,
					name TEXT NOT NULL DEFAULT '',
					selected_node_id VARCHAR(191),
					updated_at BIGINT NOT NULL,
					PRIMARY KEY (file_id, user_id, client_id)
				)`,
			)
			.run();
	});
}
