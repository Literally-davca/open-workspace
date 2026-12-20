# Drive full-text search and external storage

## Full-text search inside files

Drive search and Ctrl+K match text *inside* files, not only names, and show
a snippet around the match. Indexed kinds: PDF (text layer), Office and
OpenDocument (docx/xlsx/pptx, odt/ods/odp, RTF), native Docs/Sheets/Slides
and plain text. Scanned PDFs and images are indexed through the OCR chain
**PaddleOCR (RapidOCR/ONNX sidecar) → Tesseract sidecar → PDF text layer**
when an OCR profile is configured (`OCR_PROFILE`, `OCR_ENDPOINT`,
`OCR_TESSERACT_ENDPOINT`, see `src/lib/workspace/forms-ai.ts`); no OCR engine
is bundled, and with OCR off scans simply stay unindexed.

- Indexing runs on upload and in a background sweep (bounded batch every
  five minutes); admins can reindex or purge and set limits in
  Drive → External storage (admin section) or `POST /api/admin/drive-search`.
- Limits (admin-configurable): files up to 16 MB, extracted text up to
  600 000 characters per file. Quarantined files are never indexed.
- Permissions: every hit is re-checked against the live Drive role
  (owner or share, trashed excluded) and the indexed revision, so
  unsharing, trashing or editing a file removes/refreshes its hit.
- The assistant/MCP tool `search_drive_content` exposes the same search;
  `search_documents` remains the opt-in, cited RAG index.
- API: `GET /api/drive/content-search?q=…`.

## External storage in Drive

Admins can connect S3-compatible or WebDAV storage and browse it as a
folder in Drive (Drive → External storage): browse, download, upload, new
folder, delete. **The feature is off by default**; an admin enables it and
decides whether users may add their own mounts and whether private/LAN
endpoints (a NAS or MinIO at home) are allowed. Cloud metadata and
link-local endpoints are always blocked, redirects are never followed, and
downloads stream through the server so credentials never reach the browser.

- A private mount is visible only to its creator; an admin can publish a
  mount to everyone (read-only unless the admin allows writes).
- Credentials are stored AES-256-GCM-encrypted, fail-closed: set
  `EXTERNAL_STORAGE_ENCRYPTION_KEY` (or `DRIVE_ENCRYPTION_KEY`) to at least
  32 characters, otherwise mounts with credentials are refused. Secrets are
  never returned by the API and are included in backups only encrypted.
- Uploads are buffered server-side up to the admin limit (default 100 MB).
- **SFTP/SMB:** the mount kinds exist in the UI and data model, but this
  build bundles no SFTP/SMB client library, so they report a clear
  "not available yet" error. Expose the share over WebDAV or S3 meanwhile.
- API: `GET/POST /api/drive/external`, `PATCH/DELETE/POST(test)
  /api/drive/external/{id}`, `GET/POST/PUT/DELETE
  /api/drive/external/{id}/files`, admin policy at
  `GET/PUT /api/admin/external-storage`.
