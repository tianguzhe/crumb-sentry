import {
  backupCredentials, backupScope, collectBackupCookies, cookieMatchesHost, downloadSnapshot, generateRecoveryCode,
  mergeBackupCookies, readBackupConfig, saveBackupConfig, uploadSnapshot
} from "./backup.js";

const state = { page: null, cookies: [], kind: "all", action: null, original: null };
const $ = (selector) => document.querySelector(selector);
const panel = $("#panel");
const form = $("#editor");
const tabs = document.querySelectorAll("[data-kind]");
const backupDialog = $("#backup-dialog");
const backupForm = $("#backup-config");
const recoveryCode = backupForm.elements.namedItem("code");
const inPrivateWindow = Boolean(globalThis.chrome?.extension?.inIncognitoContext);
let backupConfig;
let backupBusy = false;

// Resolve each method on its own namespace so native methods keep their receiver.
function apiFor(namespace, method) {
  return [globalThis.chrome?.[namespace], globalThis.browser?.[namespace]]
    .find(api => typeof api?.[method] === "function");
}

let statusTimer;
function showStatus(message, warning = false) {
  clearTimeout(statusTimer);
  $("#status").toggleAttribute("data-warning", warning);
  if (message && !warning) statusTimer = setTimeout(() => showStatus(""), 4000);
  $("#mode").hidden = Boolean(message);
  $("#status").textContent = message;
  $("#status").title = message;
}

function pageURL() {
  if (!state.page?.url || !/^https?:/.test(state.page.url)) throw new Error("Open an HTTP or HTTPS page.");
  return state.page.url;
}

function cookieURL(cookie) {
  const domain = (cookie.domain || new URL(pageURL()).hostname).replace(/^\./, "");
  return `${cookie.secure ? "https" : "http"}://${domain}${cookie.path || "/"}`;
}

function editableCookie(cookie = {}) {
  return {
    name: cookie.name || "",
    value: cookie.value || "",
    domain: cookie.domain || new URL(pageURL()).hostname,
    path: cookie.path || "/",
    expirationDate: cookie.expirationDate ?? "",
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
    sameSite: cookie.sameSite || "lax",
    hostOnly: Boolean(cookie.hostOnly),
    session: Boolean(cookie.session)
  };
}

function emptyState(title, text, reset = false) {
  $("#cookie-list").replaceChildren();
  $("#empty").hidden = false;
  $("#empty .logo").classList.toggle("no-match", reset);
  $("#empty use").setAttribute("href", "icons.svg#" + (reset ? "search" : "cookie"));
  $("#empty strong").textContent = title;
  $("#empty p").textContent = text;
  $("#clear").hidden = !reset;
  $("#empty-import").hidden = true;
}

function matchesKind(cookie, kind) {
  return kind === "all" || (kind === "session" ? cookie.session : !cookie.session);
}

function searchCookies() {
  const filter = $("#filter").value.trim().toLowerCase();
  return state.cookies.filter(({ name, value, domain, path }) =>
    [name, value, domain, path].some(item => item?.toLowerCase().includes(filter))
  );
}

function highlight(node, text, query) {
  if (!query) {
    node.textContent = text;
    return;
  }
  const parts = text.split(query);
  for (const [index, part] of parts.entries()) {
    if (index % 2 === 0) node.append(part);
    else {
      const mark = document.createElement("mark");
      mark.textContent = part;
      node.append(mark);
    }
  }
}

function render() {
  const matches = searchCookies();
  for (const tab of tabs) {
    tab.setAttribute("aria-pressed", tab.dataset.kind === state.kind);
    tab.querySelector("span").textContent = matches.filter(c => matchesKind(c, tab.dataset.kind)).length;
  }

  const list = $("#cookie-list");
  const rows = document.createDocumentFragment();
  const term = $("#filter").value.trim();
  const query = term && new RegExp("(" + term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "i");
  $("#empty").hidden = true;
  for (const cookie of matches) {
    if (!matchesKind(cookie, state.kind)) continue;
    const row = $("#cookie-row-template").content.firstElementChild.cloneNode(true);
    const name = cookie.name || "Unnamed cookie";
    const scope = cookie.domain + cookie.path;
    row.title = name + " · " + scope;
    highlight(row.querySelector("strong"), name, query);
    highlight(row.querySelector("small"), scope, query);
    if (query && !row.querySelector("mark")) {
      const hint = document.createElement("mark");
      hint.textContent = "Value match";
      row.querySelector("small").prepend(hint, " ");
    }
    row.classList.toggle("session", cookie.session);
    const expiry = row.querySelector(".expiry");
    expiry.querySelector("use").setAttribute("href", "icons.svg#" + (cookie.session ? "clock" : "calendar"));
    const date = new Date(cookie.expirationDate * 1000);
    expiry.querySelector("span").textContent = cookie.session ? "Session" : date.toLocaleDateString("sv-SE");
    expiry.title = cookie.session ? "Expires when the session ends" : "Expires " + date.toLocaleString();
    row.addEventListener("click", () => openPanel("edit", cookie));
    rows.append(row);
  }
  list.replaceChildren(rows);
  const count = list.childElementCount;
  $("#results").textContent = count ? count + (count === 1 ? " cookie" : " cookies") : "";
  $("#export").disabled = !count;
  if (!state.cookies.length) {
    emptyState("No cookies yet", "This site has no cookies to display.");
    $("#empty-import").hidden = !apiFor("cookies", "set");
  } else if (!count) emptyState("No matches", "Try another search or filter.", true);
}

const actions = {
  edit: ["Edit cookie", "Save"],
  add: ["New cookie", "Add"],
  import: ["Import cookies", "Import"],
  remove: ["Delete cookie?", "Delete"],
  export: ["Export attributes", "Download JSON"],
  clearSite: ["Clear site cookies?", "Clear and reload"]
};

function setAction(action) {
  state.action = action;
  const editing = action === "edit" || action === "add";
  $("#fields").hidden = $("#fields").disabled = !editing;
  $("#import-panel").hidden = $("#import-panel").disabled = action !== "import";
  $("#remove").hidden = action !== "edit" || !apiFor("cookies", "remove");
  $("#submit").disabled = editing && !apiFor("cookies", "set");
  const destructive = action === "remove" || action === "clearSite";
  $("#question").textContent = "";
  $("#question").hidden = !destructive && action !== "export";
  $("#storage-option").hidden = action !== "clearSite";
  $("#clear-storage").checked = false;
  $("#error").textContent = "";
  $(".content").scrollTop = 0;
  $("#submit").title = editing ? "Save (Ctrl/⌘ + Enter)" : "";
  $("#submit").classList.toggle("danger", destructive);
  [$("#title").textContent, $("#submit").textContent] = actions[action];
}

function localMinute(seconds) {
  if (!seconds) return "";
  const date = new Date(seconds * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

const valueInput = form.elements.namedItem("value");
function updateSize() {
  const bytes = new TextEncoder().encode(valueInput.value).length;
  $("#value-size").textContent = bytes + (bytes === 1 ? " byte" : " bytes");
}
valueInput.addEventListener("input", updateSize);

function draft() {
  if (state.action === "import") return $("#import-data").value;
  return JSON.stringify(Array.from(new FormData(form)));
}

let initialDraft;
function openPanel(action, original = null) {
  state.original = original;
  form.reset();
  if (action !== "import") {
    const data = editableCookie(original || {});
    data.expirationDate = localMinute(data.expirationDate);
    for (const input of $("#fields").querySelectorAll("[name]")) {
      if (input.type === "checkbox") input.checked = data[input.name];
      else input.value = data[input.name];
    }
  }
  setAction(action);
  updateSize();
  initialDraft = draft();
  panel.showModal();
  const target = action === "import" ? $("#import-data") : form.elements.namedItem(original ? "value" : "name");
  target.focus();
}

function cancel() {
  if (state.action === "remove") {
    setAction("edit");
    $("#remove").focus();
  } else if (["add", "edit", "import"].includes(state.action) && initialDraft !== draft()) {
    $("#discard").returnValue = "";
    $("#discard").showModal();
  } else panel.close();
}

panel.addEventListener("close", () => {
  if (panel.open) return;
  initialDraft = null;
  state.original = null;
  form.reset();
});

$("#discard").addEventListener("close", () => {
  if ($("#discard").returnValue === "discard") panel.close();
});

form.addEventListener("keydown", event => {
  if (event.isComposing || event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
  if (!["add", "edit"].includes(state.action) || $("#submit").disabled) return;
  event.preventDefault();
  form.requestSubmit($("#submit"));
});

function downloadReport({ hostname, cookies }) {
  const report = cookies.map(({ name, domain, path, expirationDate, session, hostOnly, secure, httpOnly, sameSite }) =>
    ({ name, domain, path, expirationDate, session, hostOnly, secure, httpOnly, sameSite })
  );
  const file = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = hostname + "-cookie-attributes.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function clearWebStorage(target) {
  const api = apiFor("scripting", "executeScript");
  if (!api) throw new Error("Reload the extension and refresh the page");
  const [frame] = await api.executeScript({
    target: { tabId: target.id },
    args: [target.url, target.origin],
    func: (url, origin) => {
      if (location.href !== url || location.origin !== origin) return "Page changed";
      const failed = [];
      for (const key of ["localStorage", "sessionStorage"]) {
        try {
          window[key].clear();
        } catch {
          failed.push(key);
        }
      }
      return failed.length ? "Could not clear " + failed.join(", ") : "";
    }
  });
  if (frame?.result !== "") throw new Error(frame?.result || "Could not verify storage cleanup");
}

async function clearSite(target) {
  const [tab] = await apiFor("tabs", "query").query({ active: true, currentWindow: true });
  if (tab?.id !== target.id || tab.url !== target.url || tab.pendingUrl) {
    throw new Error("Page changed. Reopen the extension.");
  }
  const browsingData = apiFor("browsingData", "removeCookies");
  if (!browsingData) {
    throw new Error("Reload the extension to enable clearing.");
  }
  $("#submit").textContent = "Clearing…";
  if ($("#clear-storage").checked) {
    try {
      await clearWebStorage(target);
    } catch (error) {
      throw new Error(error.message + " Cookies were not cleared.");
    }
  }
  // Chrome applies the origin filter to the entire registrable domain for cookies.
  try {
    await browsingData.removeCookies({ origins: [target.origin] });
  } catch (error) {
    const prefix = $("#clear-storage").checked ? "Storage cleared. " : "";
    throw new Error(prefix + "Could not clear cookies. " + error.message);
  }
  resetFilters();
  try {
    const tabsGet = apiFor("tabs", "get");
    const tabsReload = apiFor("tabs", "reload");
    if (!tabsGet || !tabsReload) return "Cleared. Refresh the page.";
    const current = await tabsGet.get(target.id);
    if (current.url !== target.url || current.pendingUrl) return "Cleared. Page changed.";
    await tabsReload.reload(target.id);
    return "Cleared. Check sign-out status.";
  } catch {
    return "Cleared. Refresh the page.";
  }
}

// Bound writes to the popup site, including shared cookies on its parent domain.
function validateScope(data) {
  if (!cookieMatchesHost(data, new URL(pageURL()).hostname)) {
    throw new Error("Cookie domain must match the current site.");
  }
  if (typeof data.path !== "string" || !data.path.startsWith("/")) {
    throw new Error("Cookie paths must start with /.");
  }
}

function writeCookie(data, storeId) {
  validateScope(data);
  const { hostOnly, session, ...fields } = data;
  if (!fields.expirationDate) delete fields.expirationDate;
  else fields.expirationDate = Number(fields.expirationDate);
  if (hostOnly) delete fields.domain;
  // Let the browser enforce domain and public-suffix rules against the page host.
  const url = new URL(pageURL()).origin + data.path;
  return apiFor("cookies", "set").set({ url, ...fields, storeId });
}

function removeCookie(cookie) {
  return apiFor("cookies", "remove").remove({ url: cookieURL(cookie), name: cookie.name, storeId: cookie.storeId });
}

async function saveCookie(original) {
  const fields = Object.fromEntries(new FormData(form));
  fields.name = fields.name.trim();
  fields.domain = fields.domain.trim();
  if (!fields.name || !fields.domain) throw new Error("Enter a name and domain.");
  // Keep seconds and fractional precision when only other fields changed.
  if (fields.expirationDate) {
    fields.expirationDate = fields.expirationDate === localMinute(original?.expirationDate)
      ? original.expirationDate
      : new Date(fields.expirationDate).getTime() / 1000;
    if (fields.expirationDate <= Date.now() / 1000) throw new Error("Choose a future time or leave blank.");
  }
  const data = editableCookie({ ...fields, hostOnly: original?.hostOnly });
  const changed = original && ["name", "domain", "path"].some(key => original[key] !== data[key]);
  if (changed && !apiFor("cookies", "remove")) throw new Error("Cannot remove the original. Keep its name, domain and path.");
  const saved = await writeCookie(data, original?.storeId);
  if (!saved) throw new Error("Could not save. Check the attributes.");
  if (changed && (original.name !== saved.name || original.path !== saved.path ||
      original.domain.replace(/^\./, "") !== saved.domain.replace(/^\./, ""))) {
    await removeCookie(original);
  }
  return (original ? "Saved " : "Added ") + data.name;
}

async function importCookies() {
  const items = JSON.parse($("#import-data").value);
  if (!Array.isArray(items) || !items.length) throw new Error("Enter a nonempty JSON array.");
  for (const item of items) {
    if (typeof item?.name !== "string" || !item.name.trim() || typeof item.value !== "string") {
      throw new Error("Each item needs a name and a string value.");
    }
    validateScope(editableCookie(item));
  }
  let count = 0;
  for (const item of items) {
    try {
      const saved = await writeCookie(editableCookie(item));
      if (!saved) throw new Error("Could not save. Check the attributes.");
      count++;
    } catch (error) {
      throw new Error(`Imported ${count}. Item ${count + 1} failed. ${error.message}`);
    }
  }
  return `Imported ${count} cookie${count === 1 ? '' : 's'}`;
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if ($("#submit").disabled) return;
  const { action, original } = state;
  const buttons = form.querySelectorAll("button:enabled, #clear-storage:enabled");
  buttons.forEach(button => button.disabled = true);
  try {
    if (action === "export") {
      downloadReport(original);
      panel.close();
      showStatus("Download requested");
      return;
    }
    let message;
    if (action === "clearSite") {
      message = await clearSite(original);
    } else if (action === "remove") {
      await removeCookie(original);
      message = "Deleted " + original.name;
    } else if (action === "import") message = await importCookies();
    else message = await saveCookie(original);
    panel.close();
    if (action === "add" || action === "import") resetFilters();
    await loadCookies(message);
  } catch (error) {
    $("#error").textContent = error instanceof SyntaxError ? "Invalid JSON. Check quotes and commas." : error.message;
    $("#error").scrollIntoView({ block: "nearest" });
    if (action === "import") await loadCookies();
  } finally {
    $("#submit").textContent = actions[action][1];
    buttons.forEach(button => button.disabled = false);
  }
});

async function loadCookies(message = "") {
  const list = $("#cookie-list");
  const scrollTop = list.scrollTop;
  const focusedIndex = Array.from(list.children).indexOf(document.activeElement);
  $("#clear-site").disabled = $("#reload").disabled = true;
  updateBackupControls();
  showStatus("");
  $("#site").textContent = "Current site";
  $("#site").removeAttribute("title");
  $("#add").disabled = $("#import-toggle").disabled = $("#export").disabled = true;
  list.inert = true;
  list.setAttribute("aria-busy", "true");
  try {
    const tabAPI = apiFor("tabs", "query");
    const cookieAPI = apiFor("cookies", "getAll");
    if (!tabAPI) throw new Error("Open CrumbSentry from the Edge or Chrome toolbar.");
    if (!cookieAPI) throw new Error("Reload the extension to access cookies.");
    [state.page] = await tabAPI.query({ active: true, currentWindow: true });
    const url = pageURL();
    $("#site").textContent = $("#site").title = new URL(url).hostname;
    state.cookies = await cookieAPI.getAll({ url });
    render();
    const canClear = Boolean(apiFor("browsingData", "removeCookies"));
    $("#clear-site").disabled = !canClear;
    $("#clear-site").title = canClear ? "" : "Reload the extension to enable clearing";
    const canWrite = Boolean(apiFor("cookies", "set"));
    $("#add").disabled = $("#import-toggle").disabled = !canWrite;
    showStatus(message || (!canWrite ? "Cookie editing unavailable" : ""), !canWrite && !message);
    $("#filter").disabled = false;
    tabs.forEach(tab => tab.disabled = false);
  } catch (error) {
    state.cookies = [];
    render();
    $("#add").disabled = $("#import-toggle").disabled = $("#filter").disabled = true;
    tabs.forEach(tab => tab.disabled = true);
    emptyState("Cannot read cookies", error.message);
  } finally {
    list.inert = false;
    list.removeAttribute("aria-busy");
    list.scrollTop = scrollTop;
    if (focusedIndex >= 0 && !panel.open && document.activeElement === document.body) {
      (list.children[focusedIndex] || list.lastElementChild || $("#filter")).focus();
    }
    $("#reload").disabled = false;
    updateBackupControls();
  }
}

function updateBackupControls() {
  const privateWindow = inPrivateWindow || state.page?.incognito;
  $(".backup-tools").hidden = privateWindow;
  const available = !privateWindow && !backupBusy && !$("#reload").disabled &&
    /^https?:/.test(state.page?.url || "");
  $("#backup").disabled = $("#restore").disabled = !available;
  $("#backup-settings").disabled = Boolean(privateWindow || backupBusy);
  $("#mode-label").textContent = backupConfig && !privateWindow ? "Manual backups" : "Local only";
}

function showBackupStatus(message, warning = false) {
  $("#backup-status").textContent = message;
  $("#backup-status").toggleAttribute("data-warning", warning);
}

function setRecoveryMode(mode) {
  const generated = mode === "generated";
  const importing = mode === "import";
  const toggle = $("#use-recovery");
  toggle.textContent = importing ? (backupConfig ? "Keep current key" : "Create a new backup") : "Use an existing recovery code";
  toggle.setAttribute("aria-expanded", String(mode !== "default"));
  toggle.hidden = generated;
  $("#recovery-key").hidden = mode === "default";
  recoveryCode.value = generated ? generateRecoveryCode() : "";
  recoveryCode.readOnly = generated;
  recoveryCode.required = importing;
  $("#recovery-help").textContent = generated
    ? "Save this code in a password manager. You’ll need it on another device or after reinstalling."
    : "Paste the code saved when you first set up backups for this account.";
  $("#recovery-saved-row").hidden = !generated;
  $("#recovery-saved").checked = false;
  $("#recovery-saved").required = generated;
  $("#backup-error").textContent = "";
  $("#backup-save").textContent = !backupConfig && mode === "default" ? "Continue" : "Save";
}

$("#use-recovery").addEventListener("click", () => {
  setRecoveryMode(recoveryCode.required ? "default" : "import");
  if (recoveryCode.required) recoveryCode.focus();
});

function openBackupSettings(restore = false) {
  backupForm.reset();
  setRecoveryMode(restore ? "import" : "default");
  backupForm.elements.namedItem("address").value = backupConfig?.server || "";
  const token = backupForm.elements.namedItem("token");
  token.required = !backupConfig;
  token.placeholder = backupConfig ? "Leave blank to keep the saved token" : "";
  backupDialog.showModal();
}

async function runBackup(restore) {
  if (backupBusy || inPrivateWindow || state.page?.incognito) return;
  const target = { id: state.page?.id, url: state.page?.url };
  // Keep cookie edits, clearing and refresh out of a running snapshot or merge.
  const controls = document.querySelectorAll("header, main, footer");
  controls.forEach(node => node.inert = true);
  backupBusy = true;
  updateBackupControls();
  try {
    backupConfig = await readBackupConfig();
    if (!backupConfig) {
      openBackupSettings(restore);
      return;
    }
    const confirmTab = async () => {
      const [tab] = await apiFor("tabs", "query").query({ active: true, currentWindow: true });
      if (!tab || tab.id !== target.id || tab.url !== target.url || tab.pendingUrl || tab.incognito) {
        throw new Error("Page changed. Reopen the extension on the target site.");
      }
    };
    showBackupStatus(restore ? "Downloading backup…" : "Reading site cookies…");
    await confirmTab();
    const cookies = apiFor("cookies", "getAll");
    const scope = await backupScope(cookies, apiFor("permissions", "contains"), target);
    if (restore) {
      await confirmTab();
      const snapshot = await downloadSnapshot(backupConfig, scope.url.hostname);
      const { written, skipped, failed } = await mergeBackupCookies(cookies, scope, snapshot, confirmTab);
      await loadCookies();
      showBackupStatus(`Restored ${written} · Skipped ${skipped} · Failed ${failed}`, failed > 0);
    } else {
      const snapshot = await collectBackupCookies(cookies, scope);
      showBackupStatus("Encrypting and uploading backup…");
      await uploadSnapshot(backupConfig, scope.url.hostname, snapshot, confirmTab);
      showBackupStatus(`Backed up ${snapshot.length} ${snapshot.length === 1 ? "cookie" : "cookies"}.`);
    }
  } catch (error) {
    showBackupStatus(error.message, true);
  } finally {
    controls.forEach(node => node.inert = false);
    backupBusy = false;
    updateBackupControls();
  }
}

backupForm.addEventListener("submit", async event => {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(backupForm));
  if (!backupConfig && $("#recovery-key").hidden) {
    try {
      backupCredentials(fields);
      setRecoveryMode("generated");
      recoveryCode.select();
    } catch (error) {
      $("#backup-error").textContent = error.message;
    }
    return;
  }
  if (recoveryCode.required && !fields.code.trim()) {
    $("#backup-error").textContent = "Enter your saved recovery code.";
    return;
  }
  const save = $("#backup-save");
  const cancel = $("#backup-cancel");
  const fieldset = backupForm.querySelector("fieldset");
  fieldset.disabled = save.disabled = cancel.disabled = true;
  try {
    const previous = await readBackupConfig();
    backupConfig = await saveBackupConfig(fields, previous);
    backupDialog.close();
    showBackupStatus("Backup settings saved.");
    updateBackupControls();
  } catch (error) {
    $("#backup-error").textContent = error.message;
  } finally {
    fieldset.disabled = save.disabled = cancel.disabled = false;
  }
});

backupDialog.addEventListener("close", () => backupForm.reset());
backupDialog.addEventListener("cancel", event => {
  if ($("#backup-cancel").disabled) event.preventDefault();
});
$("#backup-cancel").addEventListener("click", () => backupDialog.close());
$("#backup-settings").addEventListener("click", async () => {
  backupBusy = true;
  updateBackupControls();
  try {
    backupConfig = await readBackupConfig();
    openBackupSettings();
  } catch (error) {
    showBackupStatus(error.message, true);
  } finally {
    backupBusy = false;
    updateBackupControls();
  }
});
$("#backup").addEventListener("click", () => runBackup(false));
$("#restore").addEventListener("click", () => runBackup(true));

function resetFilters() {
  state.kind = "all";
  $("#filter").value = "";
}

$("#reload").addEventListener("click", () => loadCookies("Refreshed"));
document.addEventListener("keydown", event => {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey || panel.open || backupDialog.open) return;
  const filter = $("#filter");
  if (backupBusy || filter.disabled || $("#cookie-list").inert) return;
  const row = event.target.closest(".row");
  let target;
  if (event.key === "/" && event.target !== filter) target = filter;
  if (event.target === filter) {
    if (event.key === "ArrowDown") target = $(".row");
    if (event.key === "Enter") {
      event.preventDefault();
      $(".row")?.click();
    }
  } else if (row) {
    if (event.key === "ArrowDown") target = row.nextElementSibling;
    if (event.key === "ArrowUp") target = row.previousElementSibling || filter;
  }
  if (target) {
    event.preventDefault();
    tools.hidePopover();
    target.focus();
  }
});
$("#filter").addEventListener("input", () => {
  $("#cookie-list").scrollTop = 0;
  render();
});
tabs.forEach(tab => tab.addEventListener("click", () => {
  $("#cookie-list").scrollTop = 0;
  state.kind = tab.dataset.kind;
  render();
}));
$("#clear").addEventListener("click", () => {
  resetFilters();
  render();
  $("#filter").focus();
});
$("#add").addEventListener("click", () => openPanel("add"));
const tools = $("#tools");
tools.addEventListener("click", event => {
  if (event.target.closest("button")) tools.hidePopover();
}, true);
$("#empty-import").addEventListener("click", () => $("#import-toggle").click());
$("#import-toggle").addEventListener("click", () => openPanel("import"));
$("#export").addEventListener("click", () => {
  const hostname = new URL(pageURL()).hostname;
  const cookies = searchCookies().filter(cookie => matchesKind(cookie, state.kind));
  state.original = { hostname, cookies };
  setAction("export");
  $("#question").textContent = `${hostname} · ${cookies.length} cookie${cookies.length === 1 ? '' : 's'}\n\nNames and attributes only. No values. This file cannot be reimported.`;
  panel.showModal();
  $("#cancel").focus();
});
$("#clear-site").addEventListener("click", () => {
  const url = new URL(pageURL());
  state.original = { id: state.page.id, url: state.page.url, origin: url.origin };
  setAction("clearSite");
  const available = Boolean(apiFor("scripting", "executeScript"));
  $("#clear-storage").disabled = !available;
  $("#storage-help").hidden = !available;
  $("#storage-unavailable").hidden = available;
  $("#question").textContent = `${url.origin}\n\nThis clears cookies across all subdomains and paths, then reloads this tab. This cannot be undone.`;
  panel.showModal();
  $("#cancel").focus();
});
$("#remove").addEventListener("click", () => {
  setAction("remove");
  $("#question").textContent = `Delete “${state.original.name || 'Unnamed cookie'}” from ${state.original.domain}${state.original.path}? This cannot be undone.`;
  $("#cancel").focus();
});
$("#cancel").addEventListener("click", cancel);
$("#close").addEventListener("click", cancel);
panel.addEventListener("cancel", event => {
  event.preventDefault();
  if (!$("#cancel").disabled) cancel();
});
loadCookies();
if (!inPrivateWindow) {
  readBackupConfig().then(config => {
    backupConfig = config;
    updateBackupControls();
  }).catch(error => showBackupStatus(error.message, true));
}
