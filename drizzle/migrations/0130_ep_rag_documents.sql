-- Document context chat (RAG): admin policy, user consents, opt-in sources, indexed documents and chunks (local embeddings + BM25).
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_rag_settings (id VARCHAR(32) PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, allow_shared_files INTEGER NOT NULL DEFAULT 1, require_consent INTEGER NOT NULL DEFAULT 1, embedding_mode VARCHAR(16) NOT NULL DEFAULT 'local', max_files_per_user INTEGER NOT NULL DEFAULT 200, max_total_bytes BIGINT NOT NULL DEFAULT 52428800, max_chunks_per_query INTEGER NOT NULL DEFAULT 8, max_prompt_tokens INTEGER NOT NULL DEFAULT 3500, updated_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_rag_consents (user_id VARCHAR(191) PRIMARY KEY, consented_at BIGINT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_rag_sources (id VARCHAR(191) PRIMARY KEY, user_id VARCHAR(191) NOT NULL, item_id VARCHAR(191) NOT NULL, kind VARCHAR(16) NOT NULL, name TEXT NOT NULL DEFAULT '', status VARCHAR(16) NOT NULL DEFAULT 'pending', file_count INTEGER NOT NULL DEFAULT 0, chunk_count INTEGER NOT NULL DEFAULT 0, error TEXT, last_indexed_at BIGINT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL, UNIQUE (user_id, item_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_rag_documents (user_id VARCHAR(191) NOT NULL, item_id VARCHAR(191) NOT NULL, source_id VARCHAR(191) NOT NULL DEFAULT '', owner_id VARCHAR(191) NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', version_key VARCHAR(191) NOT NULL DEFAULT '', size BIGINT NOT NULL DEFAULT 0, status VARCHAR(16) NOT NULL DEFAULT 'pending', chunk_count INTEGER NOT NULL DEFAULT 0, error TEXT, indexed_at BIGINT, PRIMARY KEY (user_id, item_id));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ep_rag_chunks (id VARCHAR(191) PRIMARY KEY, user_id VARCHAR(191) NOT NULL, item_id VARCHAR(191) NOT NULL, chunk_index INTEGER NOT NULL DEFAULT 0, section TEXT NOT NULL DEFAULT '', text TEXT NOT NULL, text_norm TEXT NOT NULL, token_count INTEGER NOT NULL DEFAULT 0, embedding_json TEXT, version_key VARCHAR(191) NOT NULL DEFAULT '', created_at BIGINT NOT NULL DEFAULT 0);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_rag_sources_user_idx ON ep_rag_sources (user_id, updated_at);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_rag_documents_user_idx ON ep_rag_documents (user_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_rag_chunks_user_item_idx ON ep_rag_chunks (user_id, item_id, chunk_index);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ep_rag_chunks_item_idx ON ep_rag_chunks (item_id);
