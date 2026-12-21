"use strict";
const $ = selector => document.querySelector(selector);
const dialog = $("dialog");
let key = "", users = [], filter = "all", operation, loading = 0, busy = false;

function logout() {
  key = "";
  loading++;
  users = [];
  filter = "all";
  operation = undefined;
  $("#description").textContent = $("#key").value = "";
  dialog.close();
  $("#edit").reset();
  $("#rows").replaceChildren();
  $("#search").value = $("#status").textContent = "";
  $("#dashboard").hidden = $("#logout").hidden = true;
  $("#login").hidden = false;
  $("#key").focus();
}

async function api(path = "", version = 0) {
  const response = await fetch("/admin/api/users" + path, {
    method: path ? "POST" : "GET",
    headers: {Authorization: "Bearer " + key, "X-Account-Version": version},
    credentials: "omit", redirect: "error", cache: "no-store"
  });
  if (response.status === 401) {
    logout();
    throw Error("管理员密钥无效，请重新登录。");
  }
  if (response.status === 409) throw Error("用户名已存在或凭证已变更，请刷新列表。");
  if (!response.ok) throw Error("操作失败，请刷新列表确认用户状态。");
  return response.json();
}

function report(error) {
  const selector = !$("#login").hidden ? "#login [role=alert]" : dialog.open ? "#edit [role=alert]" : "#status";
  $(selector).textContent = error instanceof TypeError ? "无法连接服务，请检查网络并刷新。" : error.message;
}

async function refresh() {
  const request = ++loading;
  const data = await api();
  if (request !== loading) return;
  users = data;
  $("#login").hidden = true;
  $("#dashboard").hidden = $("#logout").hidden = false;
  render();
}

if (!window.isSecureContext) {
  $("#key").disabled = $("#login button").disabled = true;
  $("#login [role=alert]").textContent = "请通过 HTTPS 或本机回环地址访问管理页面。";
}

$("#login").onsubmit = async event => {
  event.preventDefault();
  if (!window.isSecureContext) return;
  key = $("#key").value.trim();
  $("#key").value = $("#login [role=alert]").textContent = "";
  $("#login button").disabled = true;
  try { await refresh(); } catch (error) { key = ""; report(error); }
  finally { $("#login button").disabled = false; }
};
$("#logout").onclick = logout;
window.addEventListener("pagehide", logout);
$("#refresh").onclick = () => {
  $("#status").textContent = "";
  refresh().catch(report);
};

function element(tag, text, className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function render() {
  const query = $("#search").value.toLowerCase().trim();
  const visible = users.filter(u => u.name.toLowerCase().includes(query));
  const rows = $("#rows");
  rows.replaceChildren();
  for (const tab of document.querySelectorAll("[data-filter]")) {
    const kind = tab.dataset.filter;
    tab.setAttribute("aria-pressed", String(kind === filter));
    tab.querySelector("i").textContent = visible.filter(u => kind === "all" || u.active === (kind === "active")).length;
    tab.onclick = () => { filter = kind; render(); };
  }
  for (const u of visible) {
    if (filter !== "all" && u.active !== (filter === "active")) continue;
    const row = element("div", "", "row");
    const identity = element("strong", "", "identity");
    identity.append(element("span", u.name[0].toUpperCase(), "avatar"), element("span", u.name));
    const actions = element("div", "");
    const issue = element("button", u.active ? "重新生成" : "生成 Token");
    issue.onclick = () => openEditor("issue", u);
    actions.append(issue);
    if (u.active) {
      const revoke = element("button", "撤销", "danger");
      revoke.onclick = () => openEditor("revoke", u);
      actions.append(revoke);
    }
    const date = new Date(u.changed * 1000);
    row.append(identity, element("span", u.active ? "● 有效" : "已撤销", u.active ? "badge" : "badge off"),
      element("span", u.sites, "count"), element("time", date.toLocaleString("zh-CN", {dateStyle:"medium", timeStyle:"short"})), actions);
    rows.append(row);
  }
  $("#empty").textContent = rows.childElementCount ? "" : users.length ? "没有匹配的用户" : "暂无用户，添加用户后即可生成访问 Token。";
}
$("#search").oninput = render;

function openEditor(action, user = {}) {
  operation = {action, user};
  const create = action === "create", revoke = action === "revoke";
  $("#edit").reset();
  $("#result").hidden = true;
  $("#edit [role=alert]").textContent = "";
  $("#user").hidden = $("#name").disabled = !create;
  $("#title").textContent = create ? "添加用户" : revoke ? "撤销 Token" : "生成 Token";
  $("#description").textContent = create ? "创建用户并生成专属访问 Token。" :
    user.name + (revoke ? " 的所有设备将失去备份和恢复权限。已有备份会保留。" :
    user.active ? " 的旧 Token 将立即失效。请在所有设备上更新 Token。" : " 将重新获得此账户的备份和恢复权限。");
  $("#confirm").classList.toggle("danger", revoke);
  $("#confirm").hidden = false;
  $("#confirm").textContent = revoke ? "确认撤销" : create ? "创建并生成" : "确认生成";
  $("#cancel").textContent = "取消";
  dialog.showModal();
  (create ? $("#name") : $("#cancel")).focus();
}
$("#add").onclick = () => openEditor("create");
$("#cancel").onclick = () => dialog.close();
dialog.oncancel = event => { if (busy) event.preventDefault(); };
dialog.onclose = () => { $("#token").value = ""; };
$("#edit").onsubmit = async event => {
  event.preventDefault();
  if (busy || $("#confirm").hidden) return;
  const {action, user} = operation;
  const name = user.name || $("#name").value;
  busy = $("#confirm").disabled = $("#cancel").disabled = true;
  try {
    const {token} = await api("/" + encodeURIComponent(name) + "/" + action, user.version);
    if (!key) return;
    $("#edit [role=alert]").textContent = "";
    $("#status").textContent = token ? name + " 的 Token 已生成。" : name + " 的 Token 已撤销。";
    if (token) {
      $("#user").hidden = $("#confirm").hidden = true;
      $("#result").hidden = false;
      $("#title").textContent = "Token 已生成";
      $("#description").textContent = "请安全地交给 " + name + "。关闭后无法再次查看。";
      $("#token").value = token;
      $("#copy").textContent = "复制 Token";
      $("#cancel").textContent = "完成";
      $("#copy").focus();
    } else dialog.close();
    refresh().catch(error => { $("#status").textContent = ""; report(error); });
  } catch (error) { report(error); }
  finally { busy = $("#confirm").disabled = $("#cancel").disabled = false; }
};
$("#copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("#token").value);
    $("#copy").textContent = "已复制";
  } catch {
    $("#token").select();
    $("#copy").textContent = "请手动复制";
  }
};
