import { bytesToBase64, base64ToBytes } from "@/lib/crypto/base64";
import { aesGcmDecrypt, aesGcmEncrypt, importRawAesGcmKey, newAesGcmIv } from "@/lib/crypto/web-crypto";

const DEVICE_KEY_IDB = "0xmem.nostr.local-device-aes";
const deviceKeyByTestDriver = new WeakMap<object, CryptoKey>();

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

async function loadOrCreateDeviceAesKey(driverTag: object): Promise<CryptoKey> {
  const cached = deviceKeyByTestDriver.get(driverTag);
  if (cached) {
    return cached;
  }
  const db = await openDeviceKeyIdb();
  if (!db) {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    deviceKeyByTestDriver.set(driverTag, key);
    return key;
  }
  const tx = db.transaction("keys", "readwrite");
  const store = tx.objectStore("keys");
  const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
    const req = store.get(DEVICE_KEY_IDB);
    req.onsuccess = () => resolve(req.result as CryptoKey | undefined);
    req.onerror = () => reject(req.error);
  });
  if (existing) {
    deviceKeyByTestDriver.set(driverTag, existing);
    return existing;
  }
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  store.put(key, DEVICE_KEY_IDB);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  deviceKeyByTestDriver.set(driverTag, key);
  return key;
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