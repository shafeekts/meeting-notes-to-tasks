import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

// The raw transcript is never stored. Only the summary and extracted tasks are saved.

export function openDb(path) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      title TEXT NOT NULL,
      meeting_date TEXT,
      file_name TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS meetings_user ON meetings(user_id, created_at);
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
      task TEXT NOT NULL,
      owner TEXT,
      owner_email TEXT,
      due_date TEXT,
      priority TEXT NOT NULL CHECK (priority IN ('high','medium','low')),
      status TEXT NOT NULL DEFAULT 'Not started'
        CHECK (status IN ('Not started','In progress','Done')),
      planner_task_id TEXT,
      source_quote TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS tasks_meeting ON tasks(meeting_id);
    CREATE TABLE IF NOT EXISTS planner_pushes (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      meeting_id TEXT NOT NULL,
      pushed_at TEXT NOT NULL,
      task_count INTEGER NOT NULL,
      plan_id TEXT NOT NULL,
      bucket_id TEXT NOT NULL
    );
  `);
  return db;
}

export function createMeeting(db, { userId, title, meetingDate, fileName, summary, items }) {
  const id = randomUUID();
  db.exec("BEGIN");
  try {
    db.prepare(
      `INSERT INTO meetings (id, user_id, title, meeting_date, file_name, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).run(id, userId, title, meetingDate, fileName, summary, new Date().toISOString());
    const insert = db.prepare(
      `INSERT INTO tasks (id, meeting_id, task, owner, due_date, priority, source_quote, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    items.forEach((it, i) =>
      insert.run(randomUUID(), id, it.task, it.owner, it.due_date, it.priority, it.source_quote, i)
    );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return getMeeting(db, userId, id);
}

export function getMeeting(db, userId, meetingId) {
  const meeting = db
    .prepare("SELECT * FROM meetings WHERE id = ? AND user_id = ?")
    .get(meetingId, userId);
  if (!meeting) return null;
  meeting.tasks = db
    .prepare("SELECT * FROM tasks WHERE meeting_id = ? ORDER BY position")
    .all(meetingId);
  return meeting;
}

export function listMeetings(db, userId) {
  const meetings = db
    .prepare("SELECT * FROM meetings WHERE user_id = ? ORDER BY COALESCE(meeting_date, created_at) DESC, created_at DESC")
    .all(userId);
  const taskStmt = db.prepare("SELECT * FROM tasks WHERE meeting_id = ? ORDER BY position");
  for (const m of meetings) m.tasks = taskStmt.all(m.id);
  return meetings;
}

// Replace the meeting's unsent tasks with the reviewed list. Sent tasks are never touched.
export function saveReviewedTasks(db, meetingId, items) {
  db.exec("BEGIN");
  try {
    db.prepare("DELETE FROM tasks WHERE meeting_id = ? AND planner_task_id IS NULL").run(meetingId);
    const insert = db.prepare(
      `INSERT INTO tasks (id, meeting_id, task, owner, owner_email, due_date, priority, source_quote, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const ids = items.map((it, i) => {
      const id = randomUUID();
      insert.run(id, meetingId, it.task, it.owner, it.owner_email, it.due_date, it.priority, it.source_quote, i);
      return id;
    });
    db.exec("COMMIT");
    return ids;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

export function setPlannerId(db, taskId, plannerTaskId) {
  db.prepare("UPDATE tasks SET planner_task_id = ? WHERE id = ?").run(plannerTaskId, taskId);
}

export function getTaskForUser(db, userId, taskId) {
  return db
    .prepare(
      `SELECT t.* FROM tasks t JOIN meetings m ON m.id = t.meeting_id
       WHERE t.id = ? AND m.user_id = ?`
    )
    .get(taskId, userId);
}

export function setStatus(db, taskId, status) {
  db.prepare("UPDATE tasks SET status = ? WHERE id = ?").run(status, taskId);
}

export function deleteMeeting(db, userId, meetingId) {
  return db.prepare("DELETE FROM meetings WHERE id = ? AND user_id = ?").run(meetingId, userId).changes;
}

export function logPush(db, { userId, meetingId, count, planId, bucketId }) {
  db.prepare(
    `INSERT INTO planner_pushes (id, user_id, meeting_id, pushed_at, task_count, plan_id, bucket_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(randomUUID(), userId, meetingId, new Date().toISOString(), count, planId, bucketId);
}
