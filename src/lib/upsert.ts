import { schemaDialect } from "@/db/dialect";

/**
 * INSERT-or-update for raw-SQL tables, spelling the conflict clause per
 * dialect. Raw `ON CONFLICT ... excluded.*` is SQLite/PostgreSQL syntax
 * and fails outright on MySQL, which needs `ON DUPLICATE KEY UPDATE`
 * with `VALUES(...)`; several preference routes used the raw form and
 * simply 500'd on MySQL installs. Table/column names are code constants
 * at every call site and are validated as plain identifiers here.
 */
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

export async function upsertRow(
	db: Pick<D1Database, "prepare">,
	table: string,
	columns: string[],
	values: unknown[],
	conflictColumns: string[],
): Promise<void> {
	for (const identifier of [table, ...columns, ...conflictColumns]) {
		if (!IDENTIFIER.test(identifier)) throw new Error(`Invalid SQL identifier: ${identifier}`);
	}
	const placeholders = columns.map(() => "?").join(", ");
	const updates = columns.filter((column) => !conflictColumns.includes(column));
	const clause =
		schemaDialect() === "mysql"
			? `ON DUPLICATE KEY UPDATE ${updates.map((column) => `${column} = VALUES(${column})`).join(", ")}`
			: `ON CONFLICT (${conflictColumns.join(", ")}) DO UPDATE SET ${updates
					.map((column) => `${column} = excluded.${column}`)
					.join(", ")}`;
	await db
		.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders}) ${clause}`)
		.bind(...values)
		.run();
}
