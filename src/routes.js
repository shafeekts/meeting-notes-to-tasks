import express from "express";
import multer from "multer";
import { MAX_UPLOAD_BYTES, config } from "./config.js";
import { extractText, UserError } from "./extract.js";
import { extractActionItems } from "./claude.js";
import { requireUser, getGraphToken } from "./auth.js";
import * as db from "./db.js";
import * as planner from "./graph.js";

const upload = multer({
  storage: multer.memoryStorage(), // never written to disk
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 5 },
});

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const STATUSES = ["Not started", "In progress", "Done"];

function isRealDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + "T00:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function cleanItems(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new UserError("There are no tasks to send. Go back to review and keep at least one task.");
  }
  if (items.length > 200) throw new UserError("You can send up to 200 tasks at once. Delete some and try again.");
  return items.map((it, i) => {
    const n = i + 1;
    const task = String(it.task ?? "").trim();
    if (!task) throw new UserError(`Task ${n} has no title. Type a title or delete the row.`);
    if (task.length > 255) throw new UserError(`Task ${n} is longer than 255 characters. Shorten it; Planner titles are capped at 255.`);
    const owner = it.owner == null || String(it.owner).trim() === "" ? null : String(it.owner).trim().slice(0, 120);
    let ownerEmail = it.owner_email == null || String(it.owner_email).trim() === "" ? null : String(it.owner_email).trim().toLowerCase();
    if (ownerEmail && !EMAIL.test(ownerEmail)) {
      throw new UserError(`The email for task ${n} doesn't look right. Use the full address, for example name@company.com.`);
    }
    const due = it.due_date == null || it.due_date === "" ? null : String(it.due_date);
    if (due && !isRealDate(due)) throw new UserError(`The deadline for task ${n} isn't a real date. Pick one from the date picker or clear it.`);
    const priority = ["high", "medium", "low"].includes(it.priority) ? it.priority : null;
    if (!priority) throw new UserError(`Choose a priority for task ${n}.`);
    return {
      task,
      owner,
      owner_email: ownerEmail,
      due_date: due,
      priority,
      source_quote: String(it.source_quote ?? "").slice(0, 500),
    };
  });
}

// Converts sign-in expiry into a clear 401 the browser can act on.
async function token(req) {
  if (config.demoMode) return "demo";
  try {
    return await getGraphToken(req);
  } catch (err) {
    if (err.reauth) throw new UserError("Your Microsoft sign-in has expired. Sign in again, then retry.", 401);
    throw err;
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function publicTask(t) {
  return {
    id: t.id,
    task: t.task,
    owner: t.owner,
    owner_email: t.owner_email,
    due_date: t.due_date,
    priority: t.priority,
    status: t.status,
    in_planner: Boolean(t.planner_task_id),
    source_quote: t.source_quote,
  };
}

function publicMeeting(m) {
  return {
    id: m.id,
    title: m.title,
    meeting_date: m.meeting_date,
    file_name: m.file_name,
    summary: m.summary,
    created_at: m.created_at,
    tasks: (m.tasks || []).map(publicTask),
  };
}

function demoExtraction(text) {
  // Used only in DEMO_MODE when no Claude key is configured, so the screens can be tried.
  return {
    summary: "Demo data, not from Claude. Add a Claude API key on the server to extract real action items from this transcript.",
    action_items: [
      { task: "Send the revised pricing deck to the board", owner: "Priya", due_date: null, priority: "high", source_quote: text.slice(0, 120), quote_found: true },
      { task: "Book a follow-up with the design agency", owner: null, due_date: null, priority: "medium", source_quote: "", quote_found: false },
    ],
  };
}

export function apiRouter(database) {
  const r = express.Router();

  // CSRF defence: state-changing calls must carry a custom header, which a cross-site
  // form or image can't set. Cookies are also SameSite=Lax.
  r.use((req, res, next) => {
    if (req.method !== "GET" && req.get("X-Requested-With") !== "fetch") {
      return res.status(403).json({ error: "This request was blocked. Reload the page and try again." });
    }
    next();
  });

  r.get("/me", (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: "Not signed in." });
    res.json({ name: req.session.user.name, demo: config.demoMode });
  });

  r.use(requireUser);

  r.post(
    "/meetings",
    (req, res, next) =>
      upload.single("file")(req, res, (err) => {
        if (err instanceof multer.MulterError) {
          const msg = err.code === "LIMIT_FILE_SIZE"
            ? "This file is over 5 MB. Remove attachments or split the transcript, then try again."
            : "Upload one file at a time, then try again.";
          return next(new UserError(msg));
        }
        next(err);
      }),
    wrap(async (req, res) => {
      const file = req.file;
      try {
        const title = String(req.body.title || "").trim().slice(0, 200) ||
          (file?.originalname || "Meeting").replace(/\.[^.]+$/, "");
        const meetingDate = req.body.meeting_date ? String(req.body.meeting_date) : null;
        if (meetingDate && !isRealDate(meetingDate)) {
          throw new UserError("The meeting date isn't a real date. Pick it from the date picker.");
        }
        let text = await extractText(file);
        if (file) file.buffer = null; // discard the upload as soon as the text is out
        const result = config.demoMode && !process.env.ANTHROPIC_API_KEY
          ? demoExtraction(text)
          : await extractActionItems(text, { meetingDate, title });
        text = null; // the transcript is not stored anywhere
        const meeting = db.createMeeting(database, {
          userId: req.session.user.id,
          title,
          meetingDate,
          fileName: String(file.originalname).slice(0, 200),
          summary: result.summary,
          items: result.action_items,
        });
        const out = publicMeeting(meeting);
        // quote_found is a review-time hint only; it isn't stored.
        out.tasks.forEach((t, i) => (t.quote_found = result.action_items[i]?.quote_found ?? false));
        res.status(201).json(out);
      } finally {
        if (file) file.buffer = null;
      }
    })
  );

  r.get("/meetings", (req, res) => {
    res.json(db.listMeetings(database, req.session.user.id).map(publicMeeting));
  });

  r.get("/meetings/:id", (req, res) => {
    const m = db.getMeeting(database, req.session.user.id, req.params.id);
    if (!m) return res.status(404).json({ error: "This meeting wasn't found. Open it again from Task history." });
    res.json(publicMeeting(m));
  });

  r.delete("/meetings/:id", (req, res) => {
    const n = db.deleteMeeting(database, req.session.user.id, req.params.id);
    if (!n) return res.status(404).json({ error: "This meeting was already deleted. Reload Task history." });
    res.status(204).end();
  });

  r.get("/planner/plans", wrap(async (req, res) => {
    res.json(await planner.listPlans(await token(req)));
  }));

  r.get("/planner/plans/:planId/buckets", wrap(async (req, res) => {
    res.json(await planner.listBuckets(await token(req), req.params.planId));
  }));

  // Exact email match only; used to show warnings before anything is sent.
  r.post("/owners/check", wrap(async (req, res) => {
    const emails = [...new Set((req.body.emails || []).map((e) => String(e).trim().toLowerCase()))]
      .filter((e) => EMAIL.test(e))
      .slice(0, 50);
    const t = await token(req);
    const out = {};
    for (const e of emails) {
      const u = await planner.findUserByEmail(t, e);
      out[e] = u ? { matched: true, displayName: u.displayName } : { matched: false };
    }
    res.json(out);
  }));

  r.post("/meetings/:id/send", wrap(async (req, res) => {
    const userId = req.session.user.id;
    const meeting = db.getMeeting(database, userId, req.params.id);
    if (!meeting) throw new UserError("This meeting wasn't found. Upload the transcript again.", 404);
    const planId = String(req.body.planId || "");
    const bucketId = String(req.body.bucketId || "");
    if (!planId || !bucketId) throw new UserError("Choose a plan and a bucket, then send again.");
    const items = cleanItems(req.body.items);

    const t = await token(req);
    const buckets = await planner.listBuckets(t, planId);
    if (!buckets.some((b) => b.id === bucketId)) {
      throw new UserError("That bucket isn't in the chosen plan. Pick the bucket again.");
    }

    const taskIds = db.saveReviewedTasks(database, meeting.id, items);

    const resolved = {};
    for (const e of new Set(items.map((i) => i.owner_email).filter(Boolean))) {
      resolved[e] = await planner.findUserByEmail(t, e);
    }

    const warnings = [];
    const failed = [];
    let sent = 0;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const match = it.owner_email ? resolved[it.owner_email] : null;
      if (it.owner_email && !match) {
        warnings.push(`“${it.task}”: no Microsoft 365 user has the email ${it.owner_email}, so the task is unassigned in Planner.`);
      } else if (!it.owner_email && it.owner) {
        warnings.push(`“${it.task}”: ${it.owner} has no email, so the task is unassigned in Planner.`);
      }
      try {
        const created = await planner.createTask(t, {
          planId,
          bucketId,
          title: it.task,
          dueDate: it.due_date,
          priority: it.priority,
          assigneeId: match?.id,
        });
        db.setPlannerId(database, taskIds[i], created.id);
        sent++;
      } catch (err) {
        failed.push({ task: it.task, error: err.message });
      }
    }
    db.logPush(database, { userId, meetingId: meeting.id, count: sent, planId, bucketId });
    res.json({ sent, failed, warnings, meeting: publicMeeting(db.getMeeting(database, userId, meeting.id)) });
  }));

  r.patch("/tasks/:id", wrap(async (req, res) => {
    const status = req.body.status;
    if (!STATUSES.includes(status)) throw new UserError("Choose Not started, In progress or Done.");
    const task = db.getTaskForUser(database, req.session.user.id, req.params.id);
    if (!task) throw new UserError("This task wasn't found. Reload Task history.", 404);
    if (task.planner_task_id) await planner.setTaskStatus(await token(req), task.planner_task_id, status);
    db.setStatus(database, task.id, status);
    res.json({ id: task.id, status });
  }));

  // Pull the latest status of every sent task from Planner.
  r.post("/sync", wrap(async (req, res) => {
    const t = await token(req);
    let updated = 0;
    for (const m of db.listMeetings(database, req.session.user.id)) {
      for (const task of m.tasks) {
        if (!task.planner_task_id) continue;
        const status = await planner.getTaskStatus(t, task.planner_task_id);
        if (status && status !== task.status) {
          db.setStatus(database, task.id, status);
          updated++;
        }
      }
    }
    res.json({ updated });
  }));

  return r;
}
