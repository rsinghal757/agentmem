/** Abort an open IDB transaction and rethrow (prevents partial commits after validation errors). */
export function abortIdbTransaction(transaction: IDBTransaction, error: Error): never {
  try {
    transaction.abort();
  } catch {
    // ignore double-abort
  }
  throw error;
}