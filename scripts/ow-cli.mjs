#!/usr/bin/env node
/*
 * ow-cli — list/get/export Open Workspace documents, spreadsheets and
 * presentations through the public API (/api/v1/...).
 *
 *   OW_URL=https://workspace.example.com OW_API_TOKEN=ep_... \
 *     node scripts/ow-cli.mjs list documents [--query text] [--limit 20]
 *     node scripts/ow-cli.mjs get documents <id>
 *     node scripts/ow-cli.mjs export documents <id> [--out file]
 *     node scripts/ow-cli.mjs comments documents <id>
 *     node scripts/ow-cli.mjs create documents --name "Notes" [--content "<p>hi</p>"]
 *
 * The token comes from the environment only and is never stored or printed.
 * Create an api:read key (api:write for create) in Settings -> API keys.
 */

import { writeFile } from "node:fs/promises";

const RESOURCES = ["documents", "spreadsheets", "presentations"];

function usage() {
	console.error(`Usage:
  ow-cli list <${RESOURCES.join("|")}> [--query text] [--limit N]
  ow-cli get <resource> <id>
  ow-cli export <resource> <id> [--out file]
  ow-cli comments <resource> <id>
  ow-cli create <resource> --name "Title" [--content "..."]
Environment: OW_URL (default http://localhost:3000), OW_API_TOKEN (required)`);
	process.exit(2);
}

const [command, resource, ...rest] = process.argv.slice(2);
if (!command || !RESOURCES.includes(resource)) usage();

const base = (process.env.OW_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const token = process.env.OW_API_TOKEN;
if (!token) {
	console.error("OW_API_TOKEN is not set (create an api:read key in Settings -> API keys)");
	process.exit(2);
}

const args = { positional: [] };
for (let i = 0; i < rest.length; i += 1) {
	if (rest[i].startsWith("--")) args[rest[i].slice(2)] = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[++i] : "1";
	else args.positional.push(rest[i]);
}

async function api(path, init = {}) {
	const response = await fetch(`${base}${path}`, {
		...init,
		headers: { Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {}) },
	});
	if (!response.ok) {
		const detail = await response.text().catch(() => "");
		console.error(`HTTP ${response.status}: ${detail.slice(0, 500)}`);
		process.exit(1);
	}
	return response;
}

if (command === "list") {
	const params = new URLSearchParams();
	if (args.query) params.set("query", args.query);
	if (args.limit) params.set("limit", args.limit);
	const data = await (await api(`/api/v1/${resource}?${params}`)).json();
	for (const item of data[resource] ?? []) console.log(`${item.id}\t${item.role}\t${item.name}`);
} else if (command === "get" || command === "comments") {
	const id = args.positional[0] ?? usage();
	const suffix = command === "comments" ? "/comments" : "";
	console.log(JSON.stringify(await (await api(`/api/v1/${resource}/${encodeURIComponent(id)}${suffix}`)).json(), null, 2));
} else if (command === "export") {
	const id = args.positional[0] ?? usage();
	const response = await api(`/api/v1/${resource}/${encodeURIComponent(id)}/export`);
	const disposition = response.headers.get("content-disposition") ?? "";
	const name = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1];
	const out = args.out ?? (name ? decodeURIComponent(name) : `${id}.bin`);
	await writeFile(out, Buffer.from(await response.arrayBuffer()));
	console.log(out);
} else if (command === "create") {
	const data = await (await api(`/api/v1/${resource}`, {
		method: "POST",
		body: JSON.stringify({ name: args.name, content: args.content }),
	})).json();
	console.log(JSON.stringify(data.item, null, 2));
} else {
	usage();
}
