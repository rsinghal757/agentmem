import { sql } from "drizzle-orm";
import {
  pgTable,
  serial,
  text,
  timestamp,
  integer,
  unique,
  index,
  boolean,
} from "drizzle-orm/pg-core";

export const vaultNotes = pgTable(
  "vault_notes",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    noteId: text("note_id").notNull().default(sql`gen_random_uuid()::text`),
    currentRevisionId: text("current_revision_id"),
    path: text("path").notNull(),
    content: text("content").notNull(),
    title: text("title"),
    tags: text("tags"),
    noteType: text("note_type"),
    wikilinks: text("wikilinks"),
    wordCount: integer("word_count").default(0),
    searchBody: text("search_body"),
    embeddingJson: text("embedding_json"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    unique("vault_notes_user_path_unique").on(table.userId, table.path),
    unique("vault_notes_user_note_id_unique").on(table.userId, table.noteId),
  ],
);

export const vaultNoteRevisions = pgTable(
  "vault_note_revisions",
  {
    revisionId: text("revision_id").primaryKey(),
    userId: text("user_id").notNull(),
    noteId: text("note_id").notNull(),
    parentRevisionIds: text("parent_revision_ids").notNull().default("[]"),
    operation: text("operation").notNull(),
    content: text("content").notNull(),
    path: text("path").notNull(),
    schemaVersion: integer("schema_version").default(1),
    meta: text("meta"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    index("vault_note_revisions_user_note_idx").on(table.userId, table.noteId),
    index("vault_note_revisions_user_revision_idx").on(table.userId, table.revisionId),
    unique("vault_note_revisions_note_parent_unique").on(
      table.userId,
      table.noteId,
      table.parentRevisionIds,
    ),
  ],
);

export const chatThreads = pgTable(
  "chat_threads",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    title: text("title").notNull().default("New chat"),
    preview: text("preview"),
    createdAt: timestamp("created_at").defaultNow(),
    updatedAt: timestamp("updated_at").defaultNow(),
  },
  (table) => [
    index("chat_threads_user_updated_idx").on(table.userId, table.updatedAt),
  ],
);

export const chatMessages = pgTable(
  "chat_messages",
  {
    id: serial("id").primaryKey(),
    userId: text("user_id").notNull(),
    threadId: text("thread_id").notNull(),
    messageUuid: text("message_uuid").notNull(),
    role: text("role").notNull(),
    content: text("content").notNull(),
    parts: text("parts"),
    createdAt: timestamp("created_at").defaultNow(),
  },
  (table) => [
    unique("chat_messages_user_thread_uuid_unique").on(
      table.userId,
      table.threadId,
      table.messageUuid,
    ),
    index("chat_messages_user_thread_created_idx").on(
      table.userId,
      table.threadId,
      table.createdAt,
    ),
  ],
);

export type VaultNoteInsert = typeof vaultNotes.$inferInsert;
export type VaultNoteSelect = typeof vaultNotes.$inferSelect;
export type ChatMessageInsert = typeof chatMessages.$inferInsert;
export type ChatMessageSelect = typeof chatMessages.$inferSelect;
export type ChatThreadInsert = typeof chatThreads.$inferInsert;
export type ChatThreadSelect = typeof chatThreads.$inferSelect;

export const userInferenceSettings = pgTable("user_inference_settings", {
  userId: text("user_id").primaryKey(),
  providerId: text("provider_id").notNull().default("openrouter"),
  modelId: text("model_id").notNull(),
  providerConsents: text("provider_consents").notNull().default("{}"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

/** Optional link between a hosted Clerk user and a Nostr signing pubkey. */
export const nostrIdentityLinks = pgTable(
  "nostr_identity_links",
  {
    clerkUserId: text("clerk_user_id").primaryKey(),
    pubkeyHex: text("pubkey_hex").notNull(),
    linkedAt: timestamp("linked_at").defaultNow(),
  },
  (table) => [unique("nostr_identity_links_pubkey_unique").on(table.pubkeyHex)],
);

export type NostrIdentityLinkRow = typeof nostrIdentityLinks.$inferSelect;

/** Short-lived signed-link challenges (nonce is the primary key). */
export const nostrLinkChallenges = pgTable("nostr_link_challenges", {
  nonce: text("nonce").primaryKey(),
  clerkUserId: text("clerk_user_id").notNull(),
  issuedAt: timestamp("issued_at").notNull().defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
  consumedAt: timestamp("consumed_at"),
});

export type NostrLinkChallengeRow = typeof nostrLinkChallenges.$inferSelect;

export const userAgentSettings = pgTable("user_agent_settings", {
  userId: text("user_id").primaryKey(),
  policyJson: text("policy_json").notNull().default("{}"),
  contextDisclosureJson: text("context_disclosure_json").notNull().default("{}"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type UserAgentSettingsRow = typeof userAgentSettings.$inferSelect;

/** Hosted vault ciphertext transport flag — no key material. */
export const userVaultEncryptionSettings = pgTable("user_vault_encryption_settings", {
  userId: text("user_id").primaryKey(),
  atRestEncryptionEnabled: boolean("at_rest_encryption_enabled").notNull().default(false),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type UserVaultEncryptionSettingsRow =
  typeof userVaultEncryptionSettings.$inferSelect;

export const userNostrRelaySettings = pgTable("user_nostr_relay_settings", {
  userId: text("user_id").primaryKey(),
  relayUrls: text("relay_urls").notNull().default("[]"),
  syncEnabled: boolean("sync_enabled").notNull().default(false),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type UserNostrRelaySettingsRow = typeof userNostrRelaySettings.$inferSelect;
