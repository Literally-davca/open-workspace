/*
 * External storage mounts in Drive — pure core: mount kinds, input
 * validation, path safety, endpoint (SSRF) policy and the XML parsers for
 * S3 ListObjectsV2 / WebDAV PROPFIND.
 *
 * Supported for real, with no new dependency: S3-compatible storage (the
 * existing SigV4 signer in src/lib/aws) and WebDAV (plain fetch). SFTP and
 * SMB have no client library in the bundle and adding a heavy native one
 * is out of scope, so those kinds exist in the model and UI but fail with
 * a clear "not available in this build" error instead of pretending.
 * The whole feature is off by default (admin settings, store.ts).
 */

export type ExternalMountKind = "s3" | "webdav" | "sftp" | "smb";
export const EXTERNAL_MOUNT_KINDS: ExternalMountKind[] = ["s3", "webdav", "sftp", "smb"];
export const IMPLEMENTED_MOUNT_KINDS: ExternalMountKind[] = ["s3", "webdav"];

export type ExternalMountConfig = {
	/** S3: endpoint host or URL (e.g. s3.eu-central-1.amazonaws.com, minio.example.com:9000). */
	endpoint?: string;
	bucket?: string;
	region?: string;
	/** Key prefix / base path inside the bucket or share. */
	prefix?: string;
	/** S3 path-style addressing (MinIO and most self-hosted S3). Default true. */
	pathStyle?: boolean;
	/** WebDAV base URL (https://…/remote.php/dav/files/user). */
	baseUrl?: string;
	/** SFTP/SMB host. */
	host?: string;
	port?: number;
	username?: string;
	/** SMB share name. */
	share?: string;
	/** Allow plain http:// endpoints (LAN only; admin policy still applies). */
	allowHttp?: boolean;
};

export type ExternalMountSecrets = {
	accessKeyId?: string;
	secretAccessKey?: string;
	sessionToken?: string;
	password?: string;
	privateKey?: string;
};

export type ExternalMountInput = {
	name: string;
	kind: ExternalMountKind;
	/** private = only the creator; all = every signed-in user (admin-created only). */
	visibility: "private" | "all";
	readOnly: boolean;
	enabled: boolean;
	config: ExternalMountConfig;
	secrets: ExternalMountSecrets;
};

export type ExternalEntry = {
	name: string;
	/** Path relative to the mount root, "/" separated, no leading slash. */
	path: string;
	kind: "file" | "folder";
	size: number;
	contentType: string;
	modifiedAt: string | null;
};

export class ExternalStorageError extends Error {
	status: number;
	constructor(message: string, status = 400) {
		super(message);
		this.status = status;
	}
}

const clean = (value: unknown, max = 500): string => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Validates and normalises mount input from the API/UI. Throws ExternalStorageError. */
export function validateMountInput(raw: unknown): ExternalMountInput {
	const input = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
	const name = clean(input.name, 120);
	if (!name) throw new ExternalStorageError("Give the external storage a name");
	const kind = clean(input.kind, 16) as ExternalMountKind;
	if (!EXTERNAL_MOUNT_KINDS.includes(kind)) throw new ExternalStorageError("Choose a storage type: S3, WebDAV, SFTP or SMB");
	const configRaw = (input.config && typeof input.config === "object" ? input.config : {}) as Record<string, unknown>;
	const secretsRaw = (input.secrets && typeof input.secrets === "object" ? input.secrets : {}) as Record<string, unknown>;
	const config: ExternalMountConfig = {
		endpoint: clean(configRaw.endpoint, 300) || undefined,
		bucket: clean(configRaw.bucket, 255) || undefined,
		region: clean(configRaw.region, 64) || undefined,
		prefix: normalizeExternalPath(clean(configRaw.prefix, 500)) || undefined,
		pathStyle: configRaw.pathStyle !== false,
		baseUrl: clean(configRaw.baseUrl, 500) || undefined,
		host: clean(configRaw.host, 255) || undefined,
		port: Number.isFinite(Number(configRaw.port)) && Number(configRaw.port) > 0 ? Math.min(65535, Math.round(Number(configRaw.port))) : undefined,
		username: clean(configRaw.username, 255) || undefined,
		share: clean(configRaw.share, 255) || undefined,
		allowHttp: configRaw.allowHttp === true,
	};
	const secrets: ExternalMountSecrets = {
		accessKeyId: clean(secretsRaw.accessKeyId, 500) || undefined,
		secretAccessKey: clean(secretsRaw.secretAccessKey, 1000) || undefined,
		sessionToken: clean(secretsRaw.sessionToken, 4000) || undefined,
		password: typeof secretsRaw.password === "string" && secretsRaw.password ? secretsRaw.password.slice(0, 1000) : undefined,
		privateKey: typeof secretsRaw.privateKey === "string" && secretsRaw.privateKey.trim() ? secretsRaw.privateKey.slice(0, 20000) : undefined,
	};
	if (kind === "s3") {
		if (!config.bucket) throw new ExternalStorageError("S3 storage needs a bucket name");
		if (!config.endpoint && !config.region) throw new ExternalStorageError("S3 storage needs an endpoint or a region");
		if (config.endpoint) parseEndpointUrl(config.endpoint, config.allowHttp);
	}
	if (kind === "webdav") {
		if (!config.baseUrl) throw new ExternalStorageError("WebDAV storage needs a base URL");
		parseEndpointUrl(config.baseUrl, config.allowHttp);
	}
	if (kind === "sftp" || kind === "smb") {
		if (!config.host) throw new ExternalStorageError(`${kind.toUpperCase()} storage needs a host`);
		if (kind === "smb" && !config.share) throw new ExternalStorageError("SMB storage needs a share name");
	}
	return {
		name,
		kind,
		visibility: input.visibility === "all" ? "all" : "private",
		readOnly: input.readOnly === true,
		enabled: input.enabled !== false,
		config,
		secrets,
	};
}

/** Parses an endpoint that may omit the scheme; https unless http is explicitly allowed. */
export function parseEndpointUrl(raw: string, allowHttp = false): URL {
	const value = raw.trim();
	let url: URL;
	try {
		url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `${allowHttp ? "http" : "https"}://${value}`);
	} catch {
		throw new ExternalStorageError(`Invalid endpoint: ${raw}`);
	}
	if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) {
		throw new ExternalStorageError("External storage endpoints must use https:// (http:// only when explicitly allowed for a LAN server)");
	}
	if (url.username || url.password) throw new ExternalStorageError("Put credentials in the credential fields, not in the endpoint URL");
	return url;
}

/**
 * Normalises a mount-relative path: strips leading/trailing slashes and
 * rejects traversal. A mount must never be able to address anything above
 * its configured prefix/base URL.
 */
export function normalizeExternalPath(raw: string): string {
	const parts: string[] = [];
	for (const part of String(raw ?? "").replace(/\\/g, "/").split("/")) {
		const segment = part.trim();
		if (!segment || segment === ".") continue;
		if (segment === "..") throw new ExternalStorageError("Path must stay inside the external storage folder", 400);
		if (segment.includes("\0")) throw new ExternalStorageError("Invalid path", 400);
		parts.push(segment);
	}
	return parts.join("/");
}

export function joinExternalPath(base: string | undefined, path: string): string {
	return [normalizeExternalPath(base ?? ""), normalizeExternalPath(path)].filter(Boolean).join("/");
}

/* ------------------------------------------------------------ SSRF policy */

/**
 * Endpoint policy. A mount points at a server the user/admin chose, and a
 * LAN NAS is a legitimate target — but only when the admin opted in
 * (allowPrivateEndpoints, default off). Cloud metadata and other
 * link-local/multicast/reserved targets are always blocked, for everyone.
 */
export function ipBlockReason(ip: string, allowPrivate: boolean): string | null {
	const address = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0]!;
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
	if (v4) {
		const [a, b] = [Number(v4[1]), Number(v4[2])];
		if (a === 169 && b === 254) return "link-local / cloud metadata addresses are always blocked";
		if (a === 0 || a >= 240) return "reserved addresses are always blocked";
		const priv = a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
		if (priv && !allowPrivate) return "private/LAN addresses need the admin option 'allow private endpoints'";
		return null;
	}
	if (address.includes(":")) {
		if (address === "::" || address.startsWith("fe8") || address.startsWith("fe9") || address.startsWith("fea") || address.startsWith("feb")) {
			return "link-local addresses are always blocked";
		}
		if (address.startsWith("ff")) return "multicast addresses are always blocked";
		const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(address);
		if (mapped) return ipBlockReason(mapped[1]!, allowPrivate);
		const priv = address === "::1" || address.startsWith("fc") || address.startsWith("fd");
		if (priv && !allowPrivate) return "private/LAN addresses need the admin option 'allow private endpoints'";
		return null;
	}
	return "not an IP address";
}

/** Hostname-level check (literal IPs and local names); DNS is checked in service.ts. */
export function hostBlockReason(hostname: string, allowPrivate: boolean): string | null {
	const host = hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
	if (host === "metadata.google.internal") return "cloud metadata endpoints are always blocked";
	if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) return ipBlockReason(host, allowPrivate);
	if ((host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan") || host.endsWith(".home")) && !allowPrivate) {
		return "local hostnames need the admin option 'allow private endpoints'";
	}
	return null;
}

/* -------------------------------------------------------------- XML bits */

const decodeXml = (value: string) => value
	.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
	.replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
	.replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
	.replace(/&amp;/g, "&");

function xmlBlocks(xml: string, localName: string): string[] {
	const pattern = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${localName}>`, "g");
	return [...xml.matchAll(pattern)].map((match) => match[1]!);
}

function xmlTag(xml: string, localName: string): string | null {
	const match = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_-]+:)?${localName}>`).exec(xml);
	return match ? decodeXml(match[1]!.trim()) : null;
}

/** S3 ListObjectsV2 (delimiter=/) -> entries relative to `prefix`. */
export function parseS3List(xml: string, prefix: string): { entries: ExternalEntry[]; truncated: boolean } {
	const entries: ExternalEntry[] = [];
	const base = prefix ? `${normalizeExternalPath(prefix)}/` : "";
	for (const block of xmlBlocks(xml, "CommonPrefixes")) {
		const key = xmlTag(block, "Prefix");
		if (!key || key === base) continue;
		const path = key.startsWith(base) ? key.slice(base.length).replace(/\/$/, "") : key.replace(/\/$/, "");
		if (!path || path.includes("/")) continue;
		entries.push({ name: path, path, kind: "folder", size: 0, contentType: "application/x-directory", modifiedAt: null });
	}
	for (const block of xmlBlocks(xml, "Contents")) {
		const key = xmlTag(block, "Key");
		if (!key || key === base || key.endsWith("/")) continue;
		const path = key.startsWith(base) ? key.slice(base.length) : key;
		if (!path || path.includes("/")) continue;
		entries.push({
			name: path, path, kind: "file",
			size: Number(xmlTag(block, "Size") ?? 0) || 0,
			contentType: "application/octet-stream",
			modifiedAt: xmlTag(block, "LastModified"),
		});
	}
	entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1));
	return { entries, truncated: xmlTag(xml, "IsTruncated") === "true" };
}

/** WebDAV PROPFIND multistatus -> entries relative to the requested path. */
export function parseWebDavList(xml: string, requestPath: string): ExternalEntry[] {
	const entries: ExternalEntry[] = [];
	const base = normalizeExternalPath(requestPath);
	for (const block of xmlBlocks(xml, "response")) {
		const href = xmlTag(block, "href");
		if (!href) continue;
		let decoded: string;
		try {
			decoded = decodeURIComponent(new URL(href, "https://dav.invalid").pathname);
		} catch {
			continue;
		}
		const isCollection = /<(?:[A-Za-z0-9_-]+:)?collection\s*\/?>/.test(block);
		const displayName = xmlTag(block, "displayname");
		const segments = decoded.split("/").filter(Boolean);
		const name = displayName || segments[segments.length - 1] || "";
		if (!name) continue;
		// The first response is the requested folder itself.
		const path = base ? `${base}/${name}` : name;
		if (entries.length === 0 && isCollection && (decoded.endsWith(`/${base}/`) || decoded.endsWith(`/${base}`) || base === "")) {
			// Still skip only when it really is the collection we asked for:
			// its name matches the last base segment (or root listing).
			if (!base || name === base.split("/").pop()) continue;
		}
		entries.push({
			name,
			path,
			kind: isCollection ? "folder" : "file",
			size: Number(xmlTag(block, "getcontentlength") ?? 0) || 0,
			contentType: xmlTag(block, "getcontenttype") || (isCollection ? "application/x-directory" : "application/octet-stream"),
			modifiedAt: xmlTag(block, "getlastmodified"),
		});
	}
	entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1));
	return entries;
}

/** Content type guess for downloads/uploads when the server does not say. */
export function guessContentType(name: string): string {
	const extension = name.toLowerCase().split(".").pop() ?? "";
	return {
		pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv",
		json: "application/json", html: "text/html", png: "image/png", jpg: "image/jpeg",
		jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml",
		mp4: "video/mp4", mp3: "audio/mpeg", zip: "application/zip",
		docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	}[extension] ?? "application/octet-stream";
}
