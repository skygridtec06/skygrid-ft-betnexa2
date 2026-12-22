export interface AdminTransactionsSnapshot {
  transactions: any[];
  activationFees: any[];
  cachedAt: number;
}

interface StoredAdminTransactionsSnapshot extends AdminTransactionsSnapshot {
  key: string;
}

const DATABASE_NAME = "betnexa-admin-cache";
const DATABASE_VERSION = 1;
const STORE_NAME = "transactions";
let databasePromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === "undefined") {
    return Promise.reject(new Error("This browser does not support local transaction caching."));
  }
  if (databasePromise) return databasePromise;

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, { keyPath: "key" });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => {
      databasePromise = null;
      reject(request.error || new Error("Could not open the local transaction cache."));
    };
    request.onblocked = () => {
      databasePromise = null;
      reject(new Error("The local transaction cache is blocked by another browser tab."));
    };
  });

  return databasePromise;
}

function getCacheKey(adminPhone: string): string {
  const normalizedPhone = String(adminPhone || "").replace(/\D/g, "");
  if (!normalizedPhone) throw new Error("Admin phone is required to access the transaction cache.");
  return `transactions:${normalizedPhone}`;
}

export async function readAdminTransactionsCache(
  adminPhone: string,
): Promise<AdminTransactionsSnapshot | null> {
  const database = await openDatabase();
  const key = getCacheKey(adminPhone);

  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const request = transaction.objectStore(STORE_NAME).get(key);
    request.onsuccess = () => {
      const cached = request.result as StoredAdminTransactionsSnapshot | undefined;
      if (
        !cached ||
        !Array.isArray(cached.transactions) ||
        !Array.isArray(cached.activationFees) ||
        !Number.isFinite(cached.cachedAt)
      ) {
        resolve(null);
        return;
      }
      resolve({
        transactions: cached.transactions,
        activationFees: cached.activationFees,
        cachedAt: cached.cachedAt,
      });
    };
    request.onerror = () => reject(request.error || new Error("Could not read the transaction cache."));
    transaction.onabort = () => reject(transaction.error || new Error("Reading the transaction cache was aborted."));
  });
}

export async function writeAdminTransactionsCache(
  adminPhone: string,
  snapshot: AdminTransactionsSnapshot,
): Promise<void> {
  const database = await openDatabase();
  const key = getCacheKey(adminPhone);

  await new Promise<void>((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put({ key, ...snapshot } satisfies StoredAdminTransactionsSnapshot);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("Could not save the transaction cache."));
    transaction.onabort = () => reject(transaction.error || new Error("Saving the transaction cache was aborted."));
  });
}
