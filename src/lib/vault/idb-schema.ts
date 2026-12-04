export {
  backfillSearchDocsFromNotes,
  ensureMetaStore as ensureMetaObjectStore,
  ensureRevisionsStore as ensureRevisionsObjectStore,
  ensureSearchDocsStore as ensureSearchDocsObjectStore,
  ensureVaultNotesStore as ensureNotesObjectStore,
  runVaultIdbUpgrade,
  VAULT_IDB_META_STORE,
  VAULT_IDB_NAME,
  VAULT_IDB_REVISIONS_STORE,
  VAULT_IDB_STORE,
  VAULT_IDB_VERSION,
} from "./indexeddb-vault-schema";