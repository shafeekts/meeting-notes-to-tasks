import { config } from "./config.js";
import { UserError } from "./extract.js";

const GRAPH = "https://graph.microsoft.com/v1.0";

// Planner priority scale: 1 urgent, 3 important, 5 medium, 9 low.
const PRIORITY = { high: 3, medium: 5, low: 9 };
const STATUS_TO_PERCENT = { "Not started": 0, "In progress": 50, Done: 100 };

export function percentToStatus(p) {
  if (p >= 100) return "Done";
  if (p > 0) return "In progress";
  return "Not started";
}

// Noon UTC keeps the same calendar day in Planner for time zones from UTC-11 to UTC+11.
export function toPlannerDue(date) {
  return date ? `${date}T12:00:00Z` : undefined;
}

async function graph(token, path, { method = "GET", body, headers = {} } = {}) {
  const res = await fetch(path.startsWith("http") ? path : GRAPH + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.message || `Graph ${res.status}`);
    err.status = res.status;
    err.code = data?.error?.code;
    throw err;
  }
  return data;
}

async function getAll(token, path) {
  const out = [];
  let next = path;
  while (next) {
    const page = await graph(token, next);
    out.push(...(page.value || []));
    next = page["@odata.nextLink"];
  }
  return out;
}

function explain(err) {
  if (err instanceof UserError) return err;
  if (err.status === 403) {
    return new UserError("Microsoft blocked this Planner request. Check you are a member of the plan's group, or ask your admin to grant Planner access to this app.", 403);
  }
  if (err.status === 404) {
    return new UserError("That plan or bucket no longer exists. Pick another one from the list.", 404);
  }
  if (err.status === 429) {
    return new UserError("Planner is limiting requests right now. Wait a minute and try again.", 503);
  }
  return new UserError("Planner didn't respond as expected. Try again in a moment.", 502);
}

// ---------- Demo mode: an in-memory Planner so the UI can be tried locally ----------
const demo = {
  plans: [
    { id: "plan-ops", title: "Company operations" },
    { id: "plan-launch", title: "Spring launch" },
  ],
  buckets: {
    "plan-ops": [{ id: "b-todo", name: "To do" }, { id: "b-hiring", name: "Hiring" }],
    "plan-launch": [{ id: "b-launch", name: "Launch tasks" }],
  },
  users: { "priya@contoso.com": { id: "u-priya", displayName: "Priya Shah" } },
  tasks: new Map(),
};

export async function listPlans(token) {
  if (config.demoMode) return demo.plans;
  try {
    const plans = await getAll(token, "/me/planner/plans?$select=id,title");
    return plans.map((p) => ({ id: p.id, title: p.title })).sort((a, b) => a.title.localeCompare(b.title));
  } catch (err) {
    throw explain(err);
  }
}

export async function listBuckets(token, planId) {
  if (config.demoMode) return demo.buckets[planId] || [];
  try {
    const buckets = await getAll(token, `/planner/plans/${encodeURIComponent(planId)}/buckets?$select=id,name,orderHint`);
    return buckets.map((b) => ({ id: b.id, name: b.name }));
  } catch (err) {
    throw explain(err);
  }
}

// Exact lookup by the email the user typed. No fuzzy matching, no guessing.
export async function findUserByEmail(token, email) {
  if (config.demoMode) return demo.users[email.toLowerCase()] || null;
  try {
    const u = await graph(token, `/users/${encodeURIComponent(email)}?$select=id,displayName,mail,userPrincipalName`);
    return { id: u.id, displayName: u.displayName };
  } catch (err) {
    if (err.status === 404 || err.status === 400) return null;
    throw explain(err);
  }
}

export async function createTask(token, { planId, bucketId, title, dueDate, priority, assigneeId }) {
  const body = {
    planId,
    bucketId,
    title: title.slice(0, 255),
    priority: PRIORITY[priority] ?? 5,
  };
  const due = toPlannerDue(dueDate);
  if (due) body.dueDateTime = due;
  if (assigneeId) {
    body.assignments = {
      [assigneeId]: { "@odata.type": "#microsoft.graph.plannerAssignment", orderHint: " !" },
    };
  }
  if (config.demoMode) {
    const id = "demo-" + Math.random().toString(36).slice(2, 10);
    demo.tasks.set(id, { ...body, id, percentComplete: 0 });
    return { id };
  }
  try {
    return await graph(token, "/planner/tasks", { method: "POST", body });
  } catch (err) {
    throw explain(err);
  }
}

export async function getTaskStatus(token, plannerTaskId) {
  if (config.demoMode) {
    const t = demo.tasks.get(plannerTaskId);
    return t ? percentToStatus(t.percentComplete) : null;
  }
  try {
    const t = await graph(token, `/planner/tasks/${encodeURIComponent(plannerTaskId)}?$select=id,percentComplete`);
    return percentToStatus(t.percentComplete);
  } catch (err) {
    if (err.status === 404) return null;
    throw explain(err);
  }
}

// Planner needs the task's current ETag in If-Match to update it.
export async function setTaskStatus(token, plannerTaskId, status) {
  const percentComplete = STATUS_TO_PERCENT[status];
  if (config.demoMode) {
    const t = demo.tasks.get(plannerTaskId);
    if (t) t.percentComplete = percentComplete;
    return;
  }
  try {
    const t = await graph(token, `/planner/tasks/${encodeURIComponent(plannerTaskId)}`);
    await graph(token, `/planner/tasks/${encodeURIComponent(plannerTaskId)}`, {
      method: "PATCH",
      body: { percentComplete },
      headers: { "If-Match": t["@odata.etag"] },
    });
  } catch (err) {
    throw explain(err);
  }
}
