import test from "node:test";
import assert from "node:assert/strict";
import { backupCredentials, backupScope, collectBackupCookies, mergeBackupCookies, uploadSnapshot } from "../backup.js";

const tab = { id: 7, url: "https://app.example.test/home" };
const partitionKey = { topLevelSite: "https://example.test", hasCrossSiteAncestor: false };
const api = {
  getAllCookieStores: async () => [{ id: "profile", tabIds: [7] }],
  getPartitionKey: async () => ({ partitionKey })
};
const permissions = { contains: async () => true };
const cookie = {
  name: "sample", value: "fixture", path: "/other", domain: "app.example.test",
  secure: true, session: true, httpOnly: true, hostOnly: true, sameSite: "lax"
};

test("credentials stay with the configured HTTPS endpoint", () => {
  const previous = { server: "https://backup.example.test", token: "fixture" };
  assert.deepEqual(backupCredentials({ address: previous.server + "/", token: "" }, previous), previous);
  for (const address of ["http://backup.example.test", "https://other.test", previous.server + "/other"]) {
    assert.throws(() => backupCredentials({ address, token: "" }, previous));
  }
  assert.throws(() => backupCredentials({ address: "https://user:pass@backup.example.test", token: "fixture" }));
});

test("backup requires site access and a matching browser store", async () => {
  await assert.rejects(backupScope(api, { contains: async () => false }, tab), /Allow access/);
  await assert.rejects(backupScope(api, permissions, { ...tab, id: 8 }), /cookie store/);
});

test("include shared parent cookies but exclude sibling hosts and unrelated partitions", async () => {
  const scope = await backupScope(api, permissions, tab);
  const getAll = async details => {
    assert.equal(details.storeId, "profile");
    if (details.partitionKey) return [{ ...cookie, name: "partition", partitionKey }];
    return [cookie, { ...cookie, domain: ".example.test", hostOnly: false, name: "parent" },
      { ...cookie, domain: "example.test" }, { ...cookie, domain: "sibling.example.test" },
      { ...cookie, partitionKey: { ...partitionKey, topLevelSite: "https://other.test" } }];
  };
  const snapshot = await collectBackupCookies({ getAll }, scope);
  assert.deepEqual(snapshot.map(c => c.name), ["sample", "parent", "partition"]);
});

test("validate the entire snapshot and the active tab before writing any cookie", async () => {
  const scope = await backupScope(api, permissions, tab);
  const writes = [];
  const cookies = { set: async options => writes.push(options) };
  const invalid = { ...cookie, partitionKey: { ...partitionKey, hasCrossSiteAncestor: true } };
  await assert.rejects(mergeBackupCookies(cookies, scope, [cookie, invalid], async () => {}), /partition/);
  await assert.rejects(mergeBackupCookies(cookies, scope, [cookie], async () => { throw Error("changed"); }), /changed/);
  assert.equal(writes.length, 0);
  const result = await mergeBackupCookies(cookies, scope,
    [cookie, { ...cookie, session: false, expirationDate: 1 }], async () => {});
  assert.deepEqual(result, { written: 1, skipped: 1, failed: 0 });
  assert.equal(writes[0].storeId, "profile");
  assert.equal(writes[0].domain, undefined);
});

test("an empty snapshot cannot overwrite a previous backup", async () => {
  await assert.rejects(uploadSnapshot({}, "app.example.test", [], async () => {}), /previous backup was kept/);
});
