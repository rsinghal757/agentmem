import { bytesToBase64, base64ToBytes } from "@/lib/crypto/base64";
import { aesGcmDecrypt, aesGcmEncrypt, importRawAesGcmKey, newAesGcmIv } from "@/lib/crypto/web-crypto";

const DEVICE_KEY_IDB = "0xmem.nostr.local-device-aes";
const deviceKeyByTestDriver = new WeakMap<object, CryptoKey>();

let idbWriteTransactionActiveForTests = false;
let throwIfAsyncWorkDuringIdbWriteForTests = false;

/** Regression guard: Web Crypto must not run inside an IDB readwrite transaction. */
export function setThrowIfAsyncWorkDuringIdbWriteForTests(enabled: boolean): void {
  throwIfAsyncWorkDuringIdbWriteForTests = enabled;
}

export function isIdbWriteTransactionActiveForTests(): boolean {
  return idbWriteTransactionActiveForTests;
}

function nostrWrapAad(pubkeyHex: string): Uint8Array {
  return new TextEncoder().encode(`nostr-local\0${pubkeyHex}`);
}

async function openDeviceKeyIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return null;
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("0xmem-nostr-keys", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("keys");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function generateDeviceAesKey(): Promise<CryptoKey> {
  if (throwIfAsyncWorkDuringIdbWriteForTests && idbWriteTransactionActiveForTests) {
    throw new Error("async_work_inside_idb_write_transaction");
  }
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

function idbGetDeviceKey(db: IDBDatabase): Promise<CryptoKey | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("keys", "readonly");
    const req = tx.objectStore("keys").get(DEVICE_KEY_IDB);
    req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
    req.onerror = () => reject(req.error);
  });
}

/** Read-or-insert without awaiting non-IDB work inside the write transaction. */
function idbInsertDeviceKeyIfAbsent(db: IDBDatabase, candidate: CryptoKey): Promise<CryptoKey> {
  return new Promise((resolve, reject) => {
    idbWriteTransactionActiveForTests = true;
    const tx = db.transaction("keys", "readwrite");
    const store = tx.objectStore("keys");
    const req = store.get(DEVICE_KEY_IDB);
    req.onsuccess = () => {
      const existing = req.result as CryptoKey | undefined;
      if (existing) {
        resolve(existing);
        return;
      }
      store.put(candidate, DEVICE_KEY_IDB);
      resolve(candidate);
    };
    req.onerror = () => reject(req.error);
    tx.oncomplete = () => {
      idbWriteTransactionActiveForTests = false;
    };
    tx.onerror = () => {
      idbWriteTransactionActiveForTests = false;
      reject(tx.error);
    };
  });
}

async function loadOrCreateDeviceAesKey(driverTag: object): Promise<CryptoKey> {
  const cached = deviceKeyByTestDriver.get(driverTag);
  if (cached) {
    return cached;
  }
  const db = await openDeviceKeyIdb();
  if (!db) {
    const key = await generateDeviceAesKey();
    deviceKeyByTestDriver.set(driverTag, key);
    return key;
  }
  const existing = await idbGetDeviceKey(db);
  if (existing) {
    deviceKeyByTestDriver.set(driverTag, existing);
    return existing;
  }
  const candidate = await generateDeviceAesKey();
  const inserted = await idbInsertDeviceKeyIfAbsent(db, candidate);
  deviceKeyByTestDriver.set(driverTag, inserted);
  return inserted;
}

export function setDeviceAesKeyForTests(driverTag: object, key: CryptoKey | null): void {
  if (key) {
    deviceKeyByTestDriver.set(driverTag, key);
  } else {
    deviceKeyByTestDriver.delete(driverTag);
  }
}

export async function wrapNostrSecretForStorage(params: {
  driverTag: object;
  secretKey: Uint8Array;
  pubkeyHex: string;
  vaultKey?: Uint8Array | null;
}): Promise<{ ivB64: string; ctB64: string; mode: "vault" | "device" }> {
  const iv = newAesGcmIv();
  const aad = nostrWrapAad(params.pubkeyHex);
  if (params.vaultKey && params.vaultKey.length === 32) {
    const key = await importRawAesGcmKey(params.vaultKey);
    const ct = await aesGcmEncrypt(key, iv, params.secretKey, aad);
    return { ivB64: bytesToBase64(iv), ctB64: bytesToBase64(ct), mode: "vault" };
  }
  const deviceKey = await loadOrCreateDeviceAesKey(params.driverTag);
  const ct = await aesGcmEncrypt(deviceKey, iv, params.secretKey, aad);
  return { ivB64: bytesToBase64(iv), ctB64: bytesToBase64(ct), mode: "device" };
}

export async function unwrapNostrSecretFromStorage(params: {
  driverTag: object;
  pubkeyHex: string;
  ivB64: string;
  ctB64: string;
  mode: "vault" | "device";
  vaultKey?: Uint8Array | null;
}): Promise<Uint8Array> {
  const iv = base64ToBytes(params.ivB64);
  const ct = base64ToBytes(params.ctB64);
  const aad = nostrWrapAad(params.pubkeyHex);
  const key =
    params.mode === "vault"
      ? await importRawAesGcmKey(params.vaultKey!)
      : await loadOrCreateDeviceAesKey(params.driverTag);
  const plain = await aesGcmDecrypt(key, iv, ct, aad);
  return plain;
}