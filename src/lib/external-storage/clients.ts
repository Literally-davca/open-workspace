/*
 * External storage protocol clients. S3-compatible via the existing SigV4
 * signer (src/lib/aws/sigv4), WebDAV via plain fetch (PROPFIND/GET/PUT/
 * MKCOL/DELETE, Basic auth). SFTP/SMB have no client library in the
 * bundle, so they throw a clear not-implemented error — the interface is
 * here so a future library drops in without touching service/UI.
 *
 * Redirects are never followed: a mount endpoint must not be able to
 * bounce the server at a different (e.g. metadata) host.
 */

import { signAwsRequest } from "@/lib/aws/sigv4";
import {
	ExternalStorageError, guessContentType, joinExternalPath, normalizeExternalPath,
	parseEndpointUrl, parseS3List, parseWebDavList,
	type ExternalEntry, type ExternalMountConfig, type ExternalMountKind, type ExternalMountSecrets,
} from "./core";

export type ExternalClient = {
	list(path: string): Promise<{ entries: ExternalEntry[]; truncated: boolean }>;
	download(path: string): Promise<{ body: ReadableStream<Uint8Array> | null; size: number | null; contentType: string }>;
	upload(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
	mkdir(path: string): Promise<void>;
	remove(path: string, kind: "file" | "folder"): Promise<void>;
};

const TIMEOUT_MS = 60_000;

async function checkedFetch(url: URL, init: RequestInit, what: string): Promise<Response> {
	let response: Response;
	try {
		response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
	} catch (error) {
		throw new ExternalStorageError(`${what} failed: ${error instanceof Error ? error.message : "network error"}`, 502);
	}
	if (response.status >= 300 && response.status < 400) {
		throw new ExternalStorageError(`${what} redirected to another host; fix the endpoint instead of following redirects`, 502);
	}
	if (!response.ok) {
		const detail = (await response.text().catch(() => "")).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
		throw new ExternalStorageError(`${what} failed (${response.status})${detail ? `: ${detail}` : ""}`, response.status === 401 || response.status === 403 ? 403 : 502);
	}
	return response;
}

const encodePath = (path: string) => path.split("/").filter(Boolean).map(encodeURIComponent).join("/");

/* --------------------------------------------------------------------- S3 */

function s3BaseUrl(config: ExternalMountConfig): { origin: string; basePath: string; region: string } {
	const region = config.region || "us-east-1";
	if (!config.endpoint) {
		return { origin: `https://${config.bucket}.s3.${region}.amazonaws.com`, basePath: "", region };
	}
	const endpoint = parseEndpointUrl(config.endpoint, config.allowHttp);
	const endpointPath = endpoint.pathname.replace(/\/$/, "");
	if (config.pathStyle === false) {
		return { origin: `${endpoint.protocol}//${config.bucket}.${endpoint.host}`, basePath: endpointPath, region };
	}
	return { origin: endpoint.origin, basePath: `${endpointPath}/${config.bucket}`, region };
}

function s3Client(config: ExternalMountConfig, secrets: ExternalMountSecrets): ExternalClient {
	if (!secrets.accessKeyId || !secrets.secretAccessKey) {
		throw new ExternalStorageError("S3 storage needs an access key ID and secret access key", 400);
	}
	const { origin, basePath, region } = s3BaseUrl(config);
	const credentials = { accessKeyId: secrets.accessKeyId, secretAccessKey: secrets.secretAccessKey, sessionToken: secrets.sessionToken };
	const keyFor = (path: string) => joinExternalPath(config.prefix, path);

	async function request(method: string, key: string, options: { query?: Record<string, string>; body?: Uint8Array; contentType?: string } = {}): Promise<Response> {
		const url = new URL(`${origin}${basePath}${key ? `/${encodePath(key)}` : ""}`);
		for (const [name, value] of Object.entries(options.query ?? {})) url.searchParams.set(name, value);
		const headers: Record<string, string> = {};
		if (options.contentType) headers["Content-Type"] = options.contentType;
		const signed = await signAwsRequest({
			method, url, headers, body: options.body ?? new Uint8Array(0),
			region, service: "s3", credentials,
		});
		return checkedFetch(url, {
			method,
			headers: signed,
			body: method === "GET" || method === "HEAD" || method === "DELETE" ? undefined : (options.body as BodyInit),
		}, `S3 ${method}`);
	}

	return {
		async list(path) {
			const prefix = keyFor(path);
			const response = await request("GET", "", {
				query: { "list-type": "2", delimiter: "/", "max-keys": "1000", ...(prefix ? { prefix: `${prefix}/` } : {}) },
			});
			const { entries, truncated } = parseS3List(await response.text(), prefix);
			// parseS3List paths are relative to the listed prefix; re-root them.
			const root = normalizeExternalPath(path);
			return {
				truncated,
				entries: entries.map((entry) => ({ ...entry, path: root ? `${root}/${entry.name}` : entry.name })),
			};
		},
		async download(path) {
			const response = await request("GET", keyFor(path));
			return {
				body: response.body as ReadableStream<Uint8Array> | null,
				size: Number(response.headers.get("content-length")) || null,
				contentType: response.headers.get("content-type") || guessContentType(path),
			};
		},
		async upload(path, bytes, contentType) {
			await request("PUT", keyFor(path), { body: bytes, contentType: contentType || guessContentType(path) });
		},
		async mkdir(path) {
			// S3 folders are prefixes; a zero-byte marker makes an empty one visible.
			await request("PUT", `${keyFor(path)}/`, { body: new Uint8Array(0), contentType: "application/x-directory" });
		},
		async remove(path, kind) {
			if (kind === "file") {
				await request("DELETE", keyFor(path));
				return;
			}
			// Folder: delete every object under the prefix (bounded, paged).
			const prefix = `${keyFor(path)}/`;
			let token: string | undefined;
			let deleted = 0;
			do {
				const response = await request("GET", "", {
					query: { "list-type": "2", "max-keys": "1000", prefix, ...(token ? { "continuation-token": token } : {}) },
				});
				const xml = await response.text();
				const keys = [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((match) => match[1]!);
				for (const key of keys) {
					await request("DELETE", key);
					deleted += 1;
					if (deleted > 5000) throw new ExternalStorageError("Folder has more than 5000 objects; delete it in the storage itself", 400);
				}
				token = /<IsTruncated>true<\/IsTruncated>/.test(xml)
					? /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1]
					: undefined;
			} while (token);
		},
	};
}

/* ------------------------------------------------------------------ WebDAV */

function webDavClient(config: ExternalMountConfig, secrets: ExternalMountSecrets): ExternalClient {
	const base = parseEndpointUrl(config.baseUrl ?? "", config.allowHttp);
	const basePath = `${base.pathname.replace(/\/$/, "")}${config.prefix ? `/${encodePath(normalizeExternalPath(config.prefix))}` : ""}`;
	const auth = config.username
		? `Basic ${Buffer.from(`${config.username}:${secrets.password ?? ""}`, "utf8").toString("base64")}`
		: null;

	const urlFor = (path: string, folder = false) => {
		const clean = normalizeExternalPath(path);
		return new URL(`${base.origin}${basePath}${clean ? `/${encodePath(clean)}` : ""}${folder && clean ? "/" : ""}`);
	};
	const headers = (extra: Record<string, string> = {}) => ({ ...(auth ? { Authorization: auth } : {}), ...extra });

	return {
		async list(path) {
			const response = await checkedFetch(urlFor(path, true), {
				method: "PROPFIND",
				headers: headers({ Depth: "1", "Content-Type": "application/xml; charset=utf-8" }),
				body: `<?xml version="1.0"?><propfind xmlns="DAV:"><prop><displayname/><resourcetype/><getcontentlength/><getcontenttype/><getlastmodified/></prop></propfind>`,
			}, "WebDAV PROPFIND");
			return { entries: parseWebDavList(await response.text(), path), truncated: false };
		},
		async download(path) {
			const response = await checkedFetch(urlFor(path), { method: "GET", headers: headers() }, "WebDAV GET");
			return {
				body: response.body as ReadableStream<Uint8Array> | null,
				size: Number(response.headers.get("content-length")) || null,
				contentType: response.headers.get("content-type") || guessContentType(path),
			};
		},
		async upload(path, bytes, contentType) {
			await checkedFetch(urlFor(path), {
				method: "PUT",
				headers: headers({ "Content-Type": contentType || guessContentType(path) }),
				body: bytes as BodyInit,
			}, "WebDAV PUT");
		},
		async mkdir(path) {
			await checkedFetch(urlFor(path, true), { method: "MKCOL", headers: headers() }, "WebDAV MKCOL");
		},
		async remove(path, kind) {
			await checkedFetch(urlFor(path, kind === "folder"), { method: "DELETE", headers: headers() }, "WebDAV DELETE");
		},
	};
}

/* ------------------------------------------------------------ SFTP / SMB */

function notImplementedClient(kind: ExternalMountKind): ExternalClient {
	const fail = async (): Promise<never> => {
		throw new ExternalStorageError(
			`${kind.toUpperCase()} is not available in this build yet: no ${kind.toUpperCase()} client library is bundled. ` +
			"Use S3-compatible or WebDAV storage instead (many NAS systems can expose the same share over WebDAV).",
			501,
		);
	};
	return { list: fail, download: fail, upload: fail, mkdir: fail, remove: fail };
}

export function externalClient(kind: ExternalMountKind, config: ExternalMountConfig, secrets: ExternalMountSecrets): ExternalClient {
	switch (kind) {
		case "s3": return s3Client(config, secrets);
		case "webdav": return webDavClient(config, secrets);
		default: return notImplementedClient(kind);
	}
}

/** Hostname a mount will contact, for the endpoint policy check in service.ts. */
export function mountEndpointHost(kind: ExternalMountKind, config: ExternalMountConfig): string | null {
	try {
		if (kind === "s3") {
			if (!config.endpoint) return `${config.bucket}.s3.${config.region || "us-east-1"}.amazonaws.com`;
			const url = parseEndpointUrl(config.endpoint, config.allowHttp);
			return config.pathStyle === false ? `${config.bucket}.${url.hostname}` : url.hostname;
		}
		if (kind === "webdav") return parseEndpointUrl(config.baseUrl ?? "", config.allowHttp).hostname;
		return config.host ?? null;
	} catch {
		return null;
	}
}
