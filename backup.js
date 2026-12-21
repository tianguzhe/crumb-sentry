const encoder = new TextEncoder();
const maxEnvelopeBytes = 4 * 1024 * 1024;
const version = 1;
const nonceBytes = 12;
const tagBytes = 16;
const headerBytes = 1 + nonceBytes;
const sameSiteValues = new Set(["unspecified", "no_restriction", "lax", "strict"]);

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generateRecoveryCode() {
  return "CS1-" + base64url(crypto.getRandomValues(new Uint8Array(32)));
}

async function deriveBackupKeys(code) {
  if (!/^CS1-[\w-]{43}$/.test(code)) throw new Error("Enter a valid recovery code.");
  const encoded = code.slice(4);
  const secret = Uint8Array.from(atob(encoded.replace(/-/g, "+").replace(/_/g, "/")), char => char.charCodeAt(0));
  try {
    if (base64url(secret) !== encoded) throw new Error("Enter a valid recovery code.");
    const root = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
    const salt = encoder.encode("CrumbSentry backup v1");
    const params = info => ({ name: "HKDF", hash: "SHA-256", salt, info: encoder.encode(info) });
    const [encryptionKey, siteKey] = await Promise.all([
      crypto.subtle.deriveKey(params("encryption"), root, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
      crypto.subtle.deriveKey(params("site ID"), root, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign"])
    ]);
    return { encryptionKey, siteKey };
  } finally {
    secret.fill(0);
  }
}

function configStore(mode, operation) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("crumb-sentry-backup", 1);
    const failed = () => reject(new Error("Could not access local backup settings."));
    open.onerror = failed;
    open.onupgradeneeded = () => open.result.createObjectStore("settings");
    open.onsuccess = () => {
      const db = open.result;
      try {
        const transaction = db.transaction("settings", mode);
        const request = operation(transaction.objectStore("settings"));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = failed;
      } catch {
        failed();
      } finally {
        db.close();
      }
    };
  });
}

export function readBackupConfig() {
  return configStore("readonly", store => store.get("config"));
}

export function backupCredentials({ address, token }, previous) {
  let url;
  try {
    url = new URL(address.trim());
  } catch {
    throw new Error("Enter the HTTPS backup server address.");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.href.includes("?") || url.href.includes("#")) {
    throw new Error("Use an HTTPS address without credentials, a query, or a fragment.");
  }
  const server = url.href.replace(/\/+$/, "");
  const accessToken = token.trim() || (server === previous?.server ? previous.token : "");
  if (!/^[\x21-\x7e]+$/.test(accessToken) || accessToken.includes(",")) {
    throw new Error("Enter the server access token.");
  }
  return { server, token: accessToken };
}

export async function saveBackupConfig(fields, previous) {
  const { server, token: accessToken } = backupCredentials(fields, previous);
  const code = fields.code || "";
  const keys = code.trim() ? await deriveBackupKeys(code.trim()) : previous;
  if (!keys) throw new Error("Enter your saved recovery code.");
  const config = { server, token: accessToken, encryptionKey: keys.encryptionKey, siteKey: keys.siteKey };
  await configStore("readwrite", store => store.put(config, "config"));
  return config;
}

export function cookieMatchesHost(cookie, hostname) {
  const domain = typeof cookie.domain === "string" && cookie.domain.toLowerCase().replace(/^\./, "");
  return Boolean(domain && (hostname === domain || (!cookie.hostOnly && hostname.endsWith("." + domain))));
}

export async function backupScope(cookies, permissions, tab) {
  if (!cookies?.getPartitionKey || !cookies.getAllCookieStores || !permissions?.contains) {
    throw new Error("Backups require Chrome or Edge 132 or later.");
  }
  const url = new URL(tab.url);
  const [stores, { partitionKey }] = await Promise.all([
    cookies.getAllCookieStores(), cookies.getPartitionKey({ tabId: tab.id, frameId: 0 })
  ]);
  const store = stores.find(entry => entry.tabIds.includes(tab.id));
  if (!store || !partitionKey?.topLevelSite || partitionKey.hasCrossSiteAncestor) {
    throw new Error("Could not determine this site's cookie store and partition.");
  }
  const domain = new URL(partitionKey.topLevelSite).hostname;
  if (!cookieMatchesHost({ domain }, url.hostname)) throw new Error("Could not determine this site's cookie scope.");

  // getAll can silently omit cookies for hosts whose permissions were withheld.
  const origins = [];
  for (let host = url.hostname; ; host = host.slice(host.indexOf(".") + 1)) {
    origins.push(`http://${host}/*`, `https://${host}/*`);
    if (host === domain) break;
  }
  if (!await permissions.contains({ origins })) throw new Error("Allow access to this site and its shared cookie domains.");

  return {
    url,
    domain,
    storeId: store.id,
    partitions: ["http", "https"].map(scheme => ({
      topLevelSite: `${scheme}://${domain}`,
      hasCrossSiteAncestor: false
    }))
  };
}

function inPartition(key, partition) {
  return key?.topLevelSite === partition.topLevelSite && key.hasCrossSiteAncestor === partition.hasCrossSiteAncestor;
}

export async function collectBackupCookies(cookies, scope) {
  const details = { storeId: scope.storeId, domain: scope.domain };
  const [plain, ...partitioned] = await Promise.all([
    cookies.getAll(details),
    ...scope.partitions.map(partitionKey => cookies.getAll({ ...details, partitionKey }))
  ]);
  const all = plain.filter(cookie => !cookie.partitionKey);
  for (const [index, batch] of partitioned.entries()) {
    all.push(...batch.filter(cookie => inPartition(cookie.partitionKey, scope.partitions[index])));
  }
  return all.filter(cookie => cookieMatchesHost(cookie, scope.url.hostname)).map(({ storeId, ...cookie }) => cookie);
}

function optionsForCookie(cookie, scope) {
  if (!cookie || typeof cookie.name !== "string" || typeof cookie.value !== "string" ||
      typeof cookie.path !== "string" || !cookie.path.startsWith("/") ||
      ![cookie.secure, cookie.httpOnly, cookie.session, cookie.hostOnly].every(value => typeof value === "boolean") ||
      !sameSiteValues.has(cookie.sameSite) || !cookieMatchesHost(cookie, scope.url.hostname) ||
      (!cookie.session && !Number.isFinite(cookie.expirationDate))) {
    throw new Error("The backup contains invalid cookie data for this site.");
  }
  const options = {
    storeId: scope.storeId, name: cookie.name, value: cookie.value, path: cookie.path,
    secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite
  };
  if (!cookie.hostOnly) options.domain = cookie.domain;
  if (!cookie.session) options.expirationDate = cookie.expirationDate;
  if (cookie.partitionKey !== undefined) {
    const key = scope.partitions.find(partition => inPartition(cookie.partitionKey, partition));
    if (!key) throw new Error("The backup contains a cookie from a different partition.");
    options.partitionKey = key;
  }
  const url = new URL(scope.url.origin);
  // Chromium requires the setting URL to be same-site with a first-party partition.
  if (options.partitionKey) url.protocol = new URL(options.partitionKey.topLevelSite).protocol;
  else if (cookie.secure) url.protocol = "https:";
  url.pathname = cookie.path;
  options.url = url.href;
  return options;
}

export async function mergeBackupCookies(cookies, scope, snapshot, confirmTab) {
  // Validate all records before any writes, then let the browser enforce cookie rules.
  const options = snapshot.map(cookie => optionsForCookie(cookie, scope));
  await confirmTab();
  const result = { written: 0, skipped: 0, failed: 0 };
  for (const cookie of options) {
    if (cookie.expirationDate !== undefined && cookie.expirationDate <= Date.now() / 1000) {
      result.skipped++;
      continue;
    }
    try {
      if (await cookies.set(cookie)) result.written++;
      else result.failed++;
    } catch {
      result.failed++;
    }
  }
  return result;
}

async function siteRequest(config, hostname) {
  const siteID = new Uint8Array(await crypto.subtle.sign("HMAC", config.siteKey, encoder.encode(hostname)));
  const additionalData = new Uint8Array(1 + siteID.length);
  additionalData[0] = version;
  additionalData.set(siteID, 1);
  return { url: `${config.server}/v1/backups/${base64url(siteID)}`, additionalData };
}

async function requestBackup(config, url, method, body) {
  const headers = new Headers({ Authorization: `Bearer ${config.token}` });
  if (body) headers.set("Content-Type", "application/octet-stream");
  let response;
  try {
    response = await fetch(url, {
      method, body, headers, cache: "no-store", credentials: "omit", redirect: "error",
      referrerPolicy: "no-referrer", signal: AbortSignal.timeout(30000)
    });
  } catch {
    throw new Error("Could not reach the backup server. Check its HTTPS address and site access.");
  }
  if (response.status === (method === "PUT" ? 204 : 200)) return response;
  if (response.body) void response.body.cancel().catch(() => {});
  if (response.status === 401) throw new Error("The server rejected the access token.");
  if (response.status === 404 && method === "GET") throw new Error("No backup found for this site and recovery code.");
  if (response.status === 413) throw new Error("The backup exceeds the server's upload limit.");
  throw new Error(`Backup server returned HTTP ${response.status}.`);
}

export async function uploadSnapshot(config, hostname, cookies, confirmTab) {
  if (!cookies.length) throw new Error("No cookies to back up. The previous backup was kept.");
  const plaintext = encoder.encode(JSON.stringify({ hostname, capturedAt: Date.now(), cookies }));
  if (plaintext.length + headerBytes + tagBytes > maxEnvelopeBytes) throw new Error("The backup exceeds 4 MiB.");
  const { url, additionalData } = await siteRequest(config, hostname);
  const iv = crypto.getRandomValues(new Uint8Array(nonceBytes));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, config.encryptionKey, plaintext);
  const envelope = new Uint8Array(headerBytes + ciphertext.byteLength);
  envelope[0] = version;
  envelope.set(iv, 1);
  envelope.set(new Uint8Array(ciphertext), headerBytes);
  await confirmTab();
  await requestBackup(config, url, "PUT", envelope);
}

async function readEnvelope(response) {
  let size = 0;
  const chunks = [];
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxEnvelopeBytes) break;
      chunks.push(chunk);
    }
  } catch {
    throw new Error("Could not download the complete backup.");
  }
  if (size > maxEnvelopeBytes) throw new Error("The stored backup exceeds 4 MiB.");
  const envelope = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    envelope.set(chunk, offset);
    offset += chunk.length;
  }
  if (envelope.length <= headerBytes + tagBytes || envelope[0] !== version) {
    throw new Error("The stored backup has an unsupported format.");
  }
  return envelope;
}

export async function downloadSnapshot(config, hostname) {
  const { url, additionalData } = await siteRequest(config, hostname);
  const envelope = await readEnvelope(await requestBackup(config, url, "GET"));
  const iv = envelope.subarray(1, headerBytes);
  let snapshot;
  try {
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData },
      config.encryptionKey, envelope.subarray(headerBytes));
    snapshot = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  } catch {
    throw new Error("Could not verify the backup. Check the recovery code.");
  }
  if (snapshot?.hostname !== hostname || !Number.isSafeInteger(snapshot.capturedAt) ||
      !Array.isArray(snapshot.cookies) || !snapshot.cookies.length) {
    throw new Error("The backup does not match this site or its format is invalid.");
  }
  return snapshot.cookies;
}
