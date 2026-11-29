// All user-supplied and AI-generated text is rendered with textContent or form values.
// This file never assigns untrusted strings to innerHTML.

const $ = (id) => document.getElementById(id);
const state = { me: null, meeting: null, items: [], plans: [], ownerChecks: {} };
const SCREENS = ["signin", "upload", "review", "send", "history"];

// ---------- helpers ----------
async function api(path, opts = {}) {
  const headers = { "X-Requested-With": "fetch", ...(opts.headers || {}) };
  let body = opts.body;
  if (body && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(path, { method: opts.method || "GET", headers, body, credentials: "same-origin" });
  } catch {
    throw new Error("Can’t reach the server. Check your connection and try again.");
  }
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "/api/me") {
    showScreen("signin");
    showMsg("signin-error", data.error || "Your session has ended. Sign in again to continue.");
    throw new Error(data.error || "Sign in again.");
  }
  if (!res.ok) throw new Error(data.error || "Something went wrong. Try again.");
  return data;
}

function showMsg(id, text) {
  const el = $(id);
  el.textContent = text;
  el.hidden = !text;
}

function el(tag, attrs = {}, text) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") n.className = v;
    else n.setAttribute(k, v);
  }
  if (text != null) n.textContent = text;
  return n;
}

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function formatDate(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const PRIORITY_LABEL = { high: "High", medium: "Medium", low: "Low" };
const isOverdue = (t) => t.due_date && t.status !== "Done" && t.due_date < todayIso();

// ---------- routing ----------
function showScreen(name, { focus = true } = {}) {
  for (const s of SCREENS) $(`screen-${s}`).hidden = s !== name;
  const signedIn = Boolean(state.me);
  $("bar").hidden = !signedIn;
  const inFlow = ["upload", "review", "send"].includes(name);
  $("steps").hidden = !inFlow;
  for (const li of $("steps").children) {
    const idx = ["upload", "review", "send"].indexOf(li.dataset.step);
    const cur = ["upload", "review", "send"].indexOf(name);
    li.classList.toggle("current", idx === cur);
    li.classList.toggle("done", idx < cur);
    if (idx === cur) li.setAttribute("aria-current", "step");
    else li.removeAttribute("aria-current");
  }
  for (const a of document.querySelectorAll("[data-nav]")) {
    if (a.dataset.nav === name || (a.dataset.nav === "upload" && inFlow)) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  if (focus) $(`h-${name}`).focus();
}

async function route() {
  const hash = location.hash.replace("#", "") || "upload";
  if (!state.me) return showScreen("signin");
  if (hash === "history") {
    showScreen("history");
    return loadHistory();
  }
  if (hash === "review" && state.meeting) return showScreen("review");
  if (hash === "send" && state.meeting) {
    showScreen("send");
    return openSend();
  }
  if (location.hash !== "#upload") history.replaceState(null, "", "#upload");
  resetUpload();
  showScreen("upload");
}

// ---------- upload ----------
function resetUpload() {
  $("upload-form").reset();
  $("meeting-date").value = todayIso();
  showMsg("upload-error", "");
  $("upload-status").textContent = "";
}

$("upload-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  showMsg("upload-error", "");
  const file = $("file").files[0];
  if (!file) return showMsg("upload-error", "Choose a .txt, .vtt or .docx file, then select Find action items.");
  if (!/\.(txt|vtt|docx)$/i.test(file.name)) {
    return showMsg("upload-error", "Only .txt, .vtt and .docx files work. Export the transcript in one of those formats.");
  }
  if (file.size > 5 * 1024 * 1024) {
    return showMsg("upload-error", "This file is over 5 MB. Remove attachments or split the transcript, then try again.");
  }
  const fd = new FormData($("upload-form"));
  const btn = $("upload-btn");
  btn.disabled = true;
  $("upload-status").textContent = "Reading the transcript and finding action items. This can take up to a minute.";
  try {
    const meeting = await api("/api/meetings", { method: "POST", body: fd });
    loadReview(meeting);
    location.hash = "review";
  } catch (err) {
    $("upload-status").textContent = "";
    showMsg("upload-error", err.message);
  } finally {
    btn.disabled = false;
  }
});

// ---------- review ----------
function loadReview(meeting) {
  state.meeting = meeting;
  state.items = meeting.tasks
    .filter((t) => !t.in_planner)
    .map((t) => ({ ...t, owner_email: t.owner_email || "" }));
  state.ownerChecks = {};
  const parts = [meeting.file_name];
  if (meeting.meeting_date) parts.push(formatDate(meeting.meeting_date));
  $("review-meta").textContent = `${meeting.title} · ${parts.join(" · ")}`;
  $("review-summary").textContent = meeting.summary || "No summary was returned.";
  renderReviewRows();
}

function updateFlags() {
  const n = state.items.length;
  $("review-count").textContent = `(${n})`;
  $("review-empty").hidden = n > 0;
  $("to-send").disabled = n === 0;
  const noOwner = state.items.filter((i) => !i.owner?.trim()).length;
  const noDate = state.items.filter((i) => !i.due_date).length;
  const notes = [];
  if (noOwner) notes.push(`${plural(noOwner, "task has", "tasks have")} no owner`);
  if (noDate) notes.push(`${plural(noDate, "task has", "tasks have")} no deadline`);
  const box = $("review-flags");
  box.textContent = notes.length ? `${notes.join(" and ")} in the transcript. Fill them in below, or send them as they are.` : "";
  box.hidden = notes.length === 0;
}

function renderReviewRows() {
  const tbody = $("review-rows");
  tbody.replaceChildren();
  const tpl = $("tpl-review-row");
  state.items.forEach((item, idx) => {
    const row = tpl.content.firstElementChild.cloneNode(true);
    const uid = `r${idx}`;
    const q = (k) => row.querySelector(`[data-k="${k}"]`);
    for (const lab of row.querySelectorAll("label[data-for]")) {
      const target = q(lab.dataset.for);
      target.id = `${uid}-${lab.dataset.for}`;
      lab.htmlFor = target.id;
      lab.textContent = `${lab.textContent}, task ${idx + 1}`;
    }
    q("task").value = item.task;
    q("owner").value = item.owner || "";
    q("email").value = item.owner_email || "";
    q("due").value = item.due_date || "";
    q("priority").value = item.priority;
    const quote = q("quote");
    if (item.source_quote) {
      quote.textContent = item.source_quote;
      if (item.quote_found === false) {
        quote.after(el("p", { class: "hint" }, "This quote wasn’t found word for word in the transcript. Check the task before sending."));
      }
    } else {
      row.querySelector(".quote").hidden = true;
    }
    const ownerFlag = row.querySelector('[data-flag="owner"]');
    const dueFlag = row.querySelector('[data-flag="due"]');
    const sync = () => {
      ownerFlag.hidden = Boolean(item.owner?.trim());
      dueFlag.hidden = Boolean(item.due_date);
      updateFlags();
    };
    q("task").addEventListener("input", (e) => (item.task = e.target.value));
    q("owner").addEventListener("input", (e) => { item.owner = e.target.value; sync(); });
    q("email").addEventListener("input", (e) => (item.owner_email = e.target.value.trim()));
    q("due").addEventListener("change", (e) => { item.due_date = e.target.value || null; sync(); });
    q("priority").addEventListener("change", (e) => (item.priority = e.target.value));
    const del = q("delete");
    del.setAttribute("aria-label", `Delete task ${idx + 1}: ${item.task || "untitled"}`);
    del.addEventListener("click", () => {
      state.items.splice(idx, 1);
      renderReviewRows();
      const rows = tbody.querySelectorAll('[data-k="delete"]');
      (rows[Math.min(idx, rows.length - 1)] || $("add-row")).focus();
    });
    sync();
    tbody.append(row);
  });
  updateFlags();
}

$("add-row").addEventListener("click", () => {
  state.items.push({ task: "", owner: null, owner_email: "", due_date: null, priority: "medium", source_quote: "" });
  renderReviewRows();
  const areas = $("review-rows").querySelectorAll("textarea");
  areas[areas.length - 1].focus();
});

function validateItems() {
  for (let i = 0; i < state.items.length; i++) {
    const it = state.items[i];
    if (!it.task.trim()) return { idx: i, k: "task", msg: `Task ${i + 1} has no title. Type a title or delete the row.` };
    if (it.owner_email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(it.owner_email)) {
      return { idx: i, k: "email", msg: `The email for task ${i + 1} doesn’t look right. Use the full address, for example name@company.com.` };
    }
  }
  return null;
}

$("to-send").addEventListener("click", () => {
  showMsg("review-error", "");
  const problem = validateItems();
  if (problem) {
    showMsg("review-error", problem.msg);
    $(`r${problem.idx}-${problem.k}`)?.focus();
    return;
  }
  location.hash = "send";
});

// ---------- send ----------
async function openSend() {
  $("send-form-wrap").hidden = false;
  $("send-done").hidden = true;
  showMsg("send-error", "");
  updateSendSummary();
  checkOwners();
  if (!state.plans.length) {
    const sel = $("plan");
    try {
      state.plans = await api("/api/planner/plans");
      sel.replaceChildren(el("option", { value: "" }, state.plans.length ? "Choose a plan" : "No plans found"));
      for (const p of state.plans) sel.append(el("option", { value: p.id }, p.title));
      if (!state.plans.length) showMsg("send-error", "You aren’t a member of any Planner plans. Create a plan in Planner, then reload this page.");
    } catch (err) {
      sel.replaceChildren(el("option", { value: "" }, "Plans couldn’t load"));
      showMsg("send-error", err.message);
    }
  }
}

$("plan").addEventListener("change", async () => {
  const planId = $("plan").value;
  const bucket = $("bucket");
  bucket.disabled = true;
  bucket.replaceChildren(el("option", { value: "" }, planId ? "Loading buckets…" : "Choose a plan first"));
  updateSendSummary();
  if (!planId) return;
  try {
    const buckets = await api(`/api/planner/plans/${encodeURIComponent(planId)}/buckets`);
    bucket.replaceChildren(el("option", { value: "" }, buckets.length ? "Choose a bucket" : "This plan has no buckets"));
    for (const b of buckets) bucket.append(el("option", { value: b.id }, b.name));
    bucket.disabled = buckets.length === 0;
    if (!buckets.length) showMsg("send-error", "This plan has no buckets. Add a bucket in Planner, then choose the plan again.");
    else showMsg("send-error", "");
  } catch (err) {
    bucket.replaceChildren(el("option", { value: "" }, "Buckets couldn’t load"));
    showMsg("send-error", err.message);
  }
});
$("bucket").addEventListener("change", updateSendSummary);

function updateSendSummary() {
  const n = state.items.length;
  const plan = $("plan").selectedOptions[0];
  const bucket = $("bucket").selectedOptions[0];
  const ready = $("plan").value && $("bucket").value;
  $("send-summary").textContent = ready
    ? `You’re sending ${plural(n, "task", "tasks")} to ${plan.textContent}, bucket ${bucket.textContent}.`
    : `${plural(n, "task is", "tasks are")} ready. Choose a plan and a bucket.`;
  $("send-btn").disabled = !ready || n === 0;
  $("send-btn").textContent = `Send ${plural(n, "task", "tasks")}`;
}

async function checkOwners() {
  const emails = [...new Set(state.items.map((i) => i.owner_email).filter(Boolean))].filter((e) => !(e in state.ownerChecks));
  if (emails.length) {
    try {
      Object.assign(state.ownerChecks, await api("/api/owners/check", { method: "POST", body: { emails } }));
    } catch {
      /* warnings are shown again after sending */
    }
  }
  const list = $("send-warning-list");
  list.replaceChildren();
  for (const it of state.items) {
    const label = it.task || "Untitled task";
    if (it.owner_email) {
      const c = state.ownerChecks[it.owner_email.toLowerCase()];
      if (c && !c.matched) list.append(el("li", {}, `${label}: no Microsoft 365 user has the email ${it.owner_email}.`));
    } else if (it.owner?.trim()) {
      list.append(el("li", {}, `${label}: ${it.owner.trim()} has no email.`));
    } else {
      list.append(el("li", {}, `${label}: no owner.`));
    }
  }
  $("send-warnings").hidden = list.children.length === 0;
}

$("back-review").addEventListener("click", () => (location.hash = "review"));

$("send-btn").addEventListener("click", async () => {
  const btn = $("send-btn");
  btn.disabled = true;
  showMsg("send-error", "");
  const n = state.items.length;
  btn.textContent = `Sending ${plural(n, "task", "tasks")}…`;
  try {
    const result = await api(`/api/meetings/${state.meeting.id}/send`, {
      method: "POST",
      body: {
        planId: $("plan").value,
        bucketId: $("bucket").value,
        items: state.items.map((i) => ({
          task: i.task,
          owner: i.owner,
          owner_email: i.owner_email || null,
          due_date: i.due_date,
          priority: i.priority,
          source_quote: i.source_quote,
        })),
      },
    });
    showDone(result);
  } catch (err) {
    showMsg("send-error", err.message);
    updateSendSummary();
  }
});

function showDone(result) {
  state.meeting = null;
  state.items = [];
  $("send-form-wrap").hidden = true;
  const done = $("send-done");
  done.hidden = false;
  done.classList.remove("play");
  void done.offsetWidth; // restart the animation
  done.classList.add("play");
  $("done-count").textContent = result.sent
    ? `${plural(result.sent, "task", "tasks")} sent to Planner.`
    : "No tasks were sent to Planner.";
  const wl = $("done-warning-list");
  wl.replaceChildren(...result.warnings.map((w) => el("li", {}, w)));
  $("done-warnings").hidden = result.warnings.length === 0;
  const fl = $("done-failed-list");
  fl.replaceChildren(...result.failed.map((f) => el("li", {}, `${f.task}: ${f.error}`)));
  $("done-failed").hidden = result.failed.length === 0;
  if (result.failed.length) {
    fl.prepend(el("li", {}, "These tasks weren’t sent. They are saved in Task history; upload again or add them in Planner."));
  }
  $("done-count").setAttribute("tabindex", "-1");
  $("done-count").focus();
}

// ---------- history ----------
async function loadHistory() {
  showMsg("history-error", "");
  const list = $("history-list");
  try {
    const meetings = await api("/api/meetings");
    renderHistory(meetings);
  } catch (err) {
    list.replaceChildren();
    showMsg("history-error", err.message);
  }
}

function renderHistory(meetings) {
  const list = $("history-list");
  list.replaceChildren();
  $("history-empty").hidden = meetings.length > 0;
  const all = meetings.flatMap((m) => m.tasks);
  const overdue = all.filter(isOverdue).length;
  const done = all.filter((t) => t.status === "Done").length;
  $("history-totals").textContent = meetings.length
    ? `${plural(meetings.length, "meeting", "meetings")} · ${plural(all.length, "task", "tasks")} · ${done} done · ${overdue} overdue`
    : "";

  for (const m of meetings) {
    const art = el("article", { class: "meeting" });
    const head = el("div", { class: "meeting-head" });
    const h = el("h2", {}, m.title);
    const meta = el("p", { class: "meta" }, [m.meeting_date ? formatDate(m.meeting_date) : "No meeting date", m.file_name].join(" · "));
    head.append(h, meta);
    const sum = el("details", { class: "summary-toggle" });
    sum.append(el("summary", {}, "Summary"), el("p", {}, m.summary));
    art.append(head, sum);

    if (m.tasks.length === 0) {
      art.append(el("p", { class: "empty" }, "No tasks were kept from this meeting."));
    } else {
      const wrap = el("div", { class: "table-wrap" });
      const table = el("table", { class: "tasks" });
      const cap = el("caption", { class: "sr" }, `Tasks from ${m.title}`);
      const thead = el("thead");
      const hr = el("tr");
      for (const c of ["Task", "Owner", "Deadline", "Priority", "Status"]) hr.append(el("th", { scope: "col" }, c));
      thead.append(hr);
      const tbody = el("tbody");
      m.tasks.forEach((t, i) => tbody.append(historyRow(t, i, m)));
      table.append(cap, thead, tbody);
      wrap.append(table);
      art.append(wrap);
    }
    const del = el("button", { type: "button", class: "btn small subtle" }, "Delete meeting");
    del.setAttribute("aria-label", `Delete meeting ${m.title} from history`);
    del.addEventListener("click", async () => {
      if (!confirm(`Delete “${m.title}” and its tasks from this app’s history? Tasks already in Planner stay there.`)) return;
      try {
        await api(`/api/meetings/${m.id}`, { method: "DELETE" });
        loadHistory();
        $("history-status").textContent = `Deleted ${m.title}.`;
      } catch (err) {
        showMsg("history-error", err.message);
      }
    });
    art.append(el("div", { class: "row-actions" }));
    art.lastChild.append(del);
    list.append(art);
  }
}

function historyRow(t, i, m) {
  const tr = el("tr");
  if (isOverdue(t)) tr.classList.add("overdue");
  const tdTask = el("td", { "data-label": "Task" });
  tdTask.append(el("span", {}, t.task));
  if (!t.in_planner) tdTask.append(el("span", { class: "flag" }, "Not in Planner"));
  const tdOwner = el("td", { "data-label": "Owner" });
  if (t.owner) tdOwner.append(el("span", {}, t.owner));
  else tdOwner.append(el("span", { class: "flag" }, "Unassigned"));
  const tdDue = el("td", { "data-label": "Deadline", class: "num-cell" });
  if (t.due_date) tdDue.append(el("time", { datetime: t.due_date }, formatDate(t.due_date)));
  else tdDue.append(el("span", { class: "flag" }, "No date"));
  if (isOverdue(t)) tdDue.append(el("span", { class: "flag overdue-flag" }, "Overdue"));
  const tdPri = el("td", { "data-label": "Priority" }, PRIORITY_LABEL[t.priority]);
  const tdStatus = el("td", { "data-label": "Status" });
  const id = `st-${t.id}`;
  const lab = el("label", { class: "sr", for: id }, `Status of ${t.task}`);
  const sel = el("select", { id });
  for (const s of ["Not started", "In progress", "Done"]) {
    const o = el("option", { value: s }, s);
    if (s === t.status) o.selected = true;
    sel.append(o);
  }
  sel.addEventListener("change", async () => {
    const prev = t.status;
    sel.disabled = true;
    try {
      await api(`/api/tasks/${t.id}`, { method: "PATCH", body: { status: sel.value } });
      t.status = sel.value;
      tr.classList.toggle("overdue", Boolean(isOverdue(t)));
      const flag = tdDue.querySelector(".overdue-flag");
      if (isOverdue(t) && !flag) tdDue.append(el("span", { class: "flag overdue-flag" }, "Overdue"));
      if (!isOverdue(t) && flag) flag.remove();
      $("history-status").textContent = `${t.task}: ${t.status}.${t.in_planner ? " Updated in Planner." : ""}`;
    } catch (err) {
      sel.value = prev;
      showMsg("history-error", err.message);
    } finally {
      sel.disabled = false;
    }
  });
  tdStatus.append(lab, sel);
  tr.append(tdTask, tdOwner, tdDue, tdPri, tdStatus);
  return tr;
}

$("sync-btn").addEventListener("click", async () => {
  const btn = $("sync-btn");
  btn.disabled = true;
  showMsg("history-error", "");
  $("history-status").textContent = "Checking Planner…";
  try {
    const r = await api("/api/sync", { method: "POST" });
    await loadHistory();
    $("history-status").textContent = r.updated ? `${plural(r.updated, "status", "statuses")} updated from Planner.` : "Everything is up to date with Planner.";
  } catch (err) {
    $("history-status").textContent = "";
    showMsg("history-error", err.message);
  } finally {
    btn.disabled = false;
  }
});

// ---------- sign out & start ----------
$("signout").addEventListener("click", async () => {
  try {
    const r = await api("/auth/signout", { method: "POST" });
    location.href = r.redirect || "/";
  } catch {
    location.href = "/";
  }
});

// The skip link moves focus to the current screen's heading without changing the route.
document.querySelector(".skip").addEventListener("click", (e) => {
  e.preventDefault();
  document.querySelector(".screen:not([hidden]) h1")?.focus();
});

window.addEventListener("hashchange", route);

(async function start() {
  const params = new URLSearchParams(location.search);
  const err = params.get("error");
  try {
    state.me = await api("/api/me");
  } catch {
    state.me = null;
  }
  if (err) {
    history.replaceState(null, "", "/" + location.hash);
    showMsg(
      "signin-error",
      err === "consent"
        ? "Sign-in needs permission to use Planner. Try again and accept the request, or ask your Microsoft 365 admin to approve this app."
        : "Sign-in didn’t finish. Select Sign in with Microsoft to try again."
    );
  }
  route();
})();
