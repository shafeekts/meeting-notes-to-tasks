// Browser-only demo backend for the public GitHub Pages preview.
// It answers the app's /api and /auth requests inside the browser, so nothing is
// uploaded anywhere: no server, no Claude call, no Microsoft sign-in, no real Planner.
// Data is kept in this browser's localStorage only.
(function () {
  const KEY = "mnt-demo-v1";
  const load = () => {
    try { return JSON.parse(localStorage.getItem(KEY)) || { signedIn: false, meetings: [], planner: {} }; }
    catch { return { signedIn: false, meetings: [], planner: {} }; }
  };
  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));

  // "Sign in" link in the demo page points to ?signin=1.
  const params = new URLSearchParams(location.search);
  if (params.get("signin") === "1") {
    const s = load(); s.signedIn = true; save(s);
    history.replaceState(null, "", location.pathname + "#upload");
  }

  const PLANS = [{ id: "plan-ops", title: "Company operations (demo)" }, { id: "plan-launch", title: "Spring launch (demo)" }];
  const BUCKETS = {
    "plan-ops": [{ id: "b-todo", name: "To do" }, { id: "b-hiring", name: "Hiring" }],
    "plan-launch": [{ id: "b-launch", name: "Launch tasks" }],
  };
  const USERS = { "priya@contoso.com": "Priya Shah" };

  const json = (status, body) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const err = (status, msg) => json(status, { error: msg });
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));

  function vttToText(raw) {
    const lines = raw.replace(/\r\n?/g, "\n").split("\n");
    const timing = /^\s*(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s+-->/;
    const out = []; let skip = false;
    lines.forEach((line, i) => {
      const t = line.trim();
      if (!t) { skip = false; return; }
      if (skip) return;
      if (i === 0 && t.startsWith("WEBVTT")) { skip = true; return; }
      if (/^(NOTE|STYLE|REGION)(\s|$)/.test(t)) { skip = true; return; }
      if (timing.test(t) || (lines[i + 1] && timing.test(lines[i + 1].trim()))) return;
      const text = t.replace(/<v(?:\.[^\s>]+)?\s+([^>]+)>/g, "$1: ").replace(/<\/?[^>]+>/g, "").replace(/&amp;/g, "&").trim();
      if (text) out.push(text);
    });
    const merged = [];
    for (const l of out) {
      const m = /^([^:]{1,60}):\s(.*)$/.exec(l); const prev = merged[merged.length - 1];
      if (m && prev && prev.s === m[1]) prev.t += " " + m[2];
      else if (!m && prev) prev.t += " " + l;
      else merged.push(m ? { s: m[1], t: m[2] } : { s: null, t: l });
    }
    return merged.map((l) => (l.s ? `${l.s}: ${l.t}` : l.t)).join("\n");
  }

  // Simple rule-based stand-in for Claude, so the demo works with no API key.
  // It only takes an owner from the speaker who says "I'll ..." and never sets a date.
  function demoExtract(text) {
    const items = [];
    for (const line of text.split("\n")) {
      const m = /^([^:]{1,60}):\s(.*)$/.exec(line);
      const speaker = m ? m[1] : null;
      const body = m ? m[2] : line;
      for (const sentence of body.split(/(?<=[.!?])\s+/)) {
        const s = sentence.trim();
        const mine = /\bI(?:'ll| will)\s+(.+)/i.exec(s);
        const someone = /\b(?:someone|somebody|we) (?:needs? to|should|have to)\s+(.+)/i.exec(s);
        const hit = mine || someone;
        if (!hit) continue;
        // Skip negated or hedged statements such as "I'm not saying I'll build it".
        if (/\b(not|don't|never|can't|won't)\b[^.]*$/i.test(s.slice(0, hit.index))) continue;
        let task = hit[1].replace(/[.!?]+$/, "").trim();
        if (task.split(" ").length < 3) continue;
        task = task.charAt(0).toUpperCase() + task.slice(1);
        items.push({ task: task.slice(0, 120), owner: mine ? speaker : null, due_date: null, priority: /urgent|asap|blocking|top priority/i.test(s) ? "high" : "medium", source_quote: s.slice(0, 300) });
        if (items.length >= 30) break;
      }
    }
    return {
      summary: "Demo result from a simple rule-based extractor, not from Claude. In the full app, Claude reads the transcript, writes a summary and turns phrases like “by Friday” into dates.",
      items,
    };
  }

  const pub = (m) => ({ ...m, tasks: m.tasks.map((t) => ({ ...t, in_planner: Boolean(t.planner_task_id) })) });

  async function handle(path, method, body) {
    const s = load();
    if (path === "/auth/signout") { save({ ...s, signedIn: false }); return json(200, { redirect: location.pathname }); }
    if (path === "/api/me") return s.signedIn ? json(200, { name: "Demo user", demo: true }) : err(401, "Not signed in.");
    if (!s.signedIn) return err(401, "Your session has ended. Sign in again to continue.");

    if (path === "/api/meetings" && method === "POST") {
      const file = body.get("file");
      if (!file || !file.name) return err(400, "Choose a .txt, .vtt or .docx file, then upload it.");
      if (/\.docx$/i.test(file.name)) return err(400, "This online demo reads .txt and .vtt files only. Save the transcript as .txt, or run the full app to use .docx.");
      if (!/\.(txt|vtt)$/i.test(file.name)) return err(400, "Only .txt, .vtt and .docx files work. Export the transcript in one of those formats.");
      if (file.size > 5 * 1024 * 1024) return err(400, "This file is over 5 MB. Remove attachments or split the transcript, then try again.");
      let text = await file.text();
      if (/\.vtt$/i.test(file.name)) {
        if (!/^\s*WEBVTT/.test(text)) return err(400, "This .vtt file is missing its WEBVTT header. Download the transcript again from Teams or Zoom.");
        text = vttToText(text);
      }
      if (text.trim().length < 20) return err(400, "This file has almost no text. Check you exported the full transcript and try again.");
      await new Promise((r) => setTimeout(r, 600));
      const r = demoExtract(text);
      const meeting = {
        id: uid(), title: String(body.get("title") || "").trim() || file.name.replace(/\.[^.]+$/, ""),
        meeting_date: body.get("meeting_date") || null, file_name: file.name, summary: r.summary, created_at: new Date().toISOString(),
        tasks: r.items.map((it) => ({ id: uid(), ...it, owner_email: null, status: "Not started", planner_task_id: null, quote_found: true })),
      };
      s.meetings.unshift(meeting); save(s);
      return json(201, pub(meeting));
    }
    if (path === "/api/meetings" && method === "GET") return json(200, s.meetings.map(pub));
    let m;
    if ((m = /^\/api\/meetings\/([^/]+)$/.exec(path)) && method === "DELETE") {
      s.meetings = s.meetings.filter((x) => x.id !== m[1]); save(s); return json(204);
    }
    if (path === "/api/planner/plans") return json(200, PLANS);
    if ((m = /^\/api\/planner\/plans\/([^/]+)\/buckets$/.exec(path))) return json(200, BUCKETS[decodeURIComponent(m[1])] || []);
    if (path === "/api/owners/check") {
      const out = {};
      for (const e of body.emails || []) out[e.toLowerCase()] = USERS[e.toLowerCase()] ? { matched: true, displayName: USERS[e.toLowerCase()] } : { matched: false };
      return json(200, out);
    }
    if ((m = /^\/api\/meetings\/([^/]+)\/send$/.exec(path))) {
      const meeting = s.meetings.find((x) => x.id === m[1]);
      if (!meeting) return err(404, "This meeting wasn't found. Upload the transcript again.");
      if (!body.planId || !body.bucketId) return err(400, "Choose a plan and a bucket, then send again.");
      const warnings = [];
      meeting.tasks = meeting.tasks.filter((t) => t.planner_task_id).concat(body.items.map((it) => {
        if (it.owner_email && !USERS[it.owner_email.toLowerCase()]) warnings.push(`“${it.task}”: no Microsoft 365 user has the email ${it.owner_email}, so the task is unassigned in Planner.`);
        else if (!it.owner_email && it.owner) warnings.push(`“${it.task}”: ${it.owner} has no email, so the task is unassigned in Planner.`);
        return { id: uid(), ...it, status: "Not started", planner_task_id: "demo-" + uid() };
      }));
      save(s);
      await new Promise((r) => setTimeout(r, 500));
      return json(200, { sent: body.items.length, failed: [], warnings, meeting: pub(meeting) });
    }
    if ((m = /^\/api\/tasks\/([^/]+)$/.exec(path)) && method === "PATCH") {
      for (const mt of s.meetings) for (const t of mt.tasks) if (t.id === m[1]) t.status = body.status;
      save(s); return json(200, { id: m[1], status: body.status });
    }
    if (path === "/api/sync") return json(200, { updated: 0 });
    return err(404, "That address doesn't exist in the demo. Reload the page and try again.");
  }

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (url.origin === location.origin && /^\/(api|auth)\//.test(url.pathname)) {
      let body = init.body;
      if (typeof body === "string") { try { body = JSON.parse(body); } catch { body = {}; } }
      return handle(url.pathname, (init.method || "GET").toUpperCase(), body || {});
    }
    return realFetch(input, init);
  };
})();
