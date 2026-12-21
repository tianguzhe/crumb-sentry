"use strict";
const $ = selector => document.querySelector(selector);
const dialog = $("dialog");
const tabs = document.querySelectorAll("[data-filter]");
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
let key = "";
let users = [];
let filter = "all";
let operation;
let loading = 0;
let busy = false;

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

function accountRow(user) {
  const row = element("div", "", "row");
  const identity = element("strong", "", "identity");
  identity.append(element("span", user.name[0].toUpperCase(), "avatar"), element("span", user.name));
  const actions = element("div", "");
  const issue = element("button", user.active ? "重新生成" : "生成 Token");
  issue.onclick = () => openEditor("issue", user);
  actions.append(issue);
  if (user.active) {
    const revoke = element("button", "撤销", "danger");
    revoke.onclick = () => openEditor("revoke", user);
    actions.append(revoke);
  }
  const date = new Date(user.changed * 1000);
  row.append(identity, element("span", user.active ? "● 有效" : "已撤销", user.active ? "badge" : "badge off"),
    element("span", user.sites, "count"), element("time", dateFormat.format(date)), actions);
  return row;
}

function render() {
  const query = $("#search").value.toLowerCase().trim();
  const counts = { all: 0, active: 0, revoked: 0 };
  const rows = document.createDocumentFragment();
  for (const user of users) {
    if (!user.name.toLowerCase().includes(query)) continue;
    const status = user.active ? "active" : "revoked";
    counts.all++;
    counts[status]++;
    if (filter === "all" || filter === status) rows.append(accountRow(user));
  }
  for (const tab of tabs) {
    const kind = tab.dataset.filter;
    tab.setAttribute("aria-pressed", String(kind === filter));
    tab.querySelector("i").textContent = counts[kind];
  }
  $("#rows").replaceChildren(rows);
  const emptyMessage = users.length ? "没有匹配的用户" : "暂无用户，添加用户后即可生成访问 Token。";
  $("#empty").textContent = counts[filter] ? "" : emptyMessage;
}

for (const tab of tabs) {
  tab.onclick = () => {
    filter = tab.dataset.filter;
    render();
  };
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
