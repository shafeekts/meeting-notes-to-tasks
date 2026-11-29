import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { vttToText, validateUpload, extractText, UserError } from "../src/extract.js";
import { sanitiseItems } from "../src/claude.js";
import { openDb, createMeeting, listMeetings, saveReviewedTasks, getMeeting } from "../src/db.js";
import { toPlannerDue, percentToStatus } from "../src/graph.js";

const file = (name, content) => {
  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  return { originalname: name, size: buffer.length, buffer };
};

test("vtt: removes header, notes, cue numbers and timestamps; keeps speakers", () => {
  const vtt = [
    "WEBVTT", "Kind: captions", "",
    "NOTE this is a note", "spanning lines", "",
    "1", "00:00:01.000 --> 00:00:04.000", "<v Ana Lopez>I'll send the deck</v>", "",
    "2", "00:00:04.200 --> 00:00:06.000 align:start", "<v Ana Lopez>by Friday.</v>", "",
    "intro-cue", "00:06.500 --> 00:08.000", "<v.loud Ben>Thanks &amp; noted.</v>", "",
  ].join("\r\n");
  const out = vttToText(vtt);
  assert.equal(out, "Ana Lopez: I'll send the deck by Friday.\nBen: Thanks & noted.");
  assert.doesNotMatch(out, /-->|WEBVTT|NOTE|^\d+$/m);
});

test("sample vtt converts cleanly and is about 2,000 words", async () => {
  const buf = readFileSync(new URL("../samples/weekly-sync-2026-11-24.vtt", import.meta.url));
  const text = await extractText(file("s.vtt", buf));
  assert.doesNotMatch(text, /\d\d:\d\d:\d\d\.\d{3}|-->/);
  const words = text.split(/\s+/).length;
  assert.ok(words > 1800 && words < 2300, `got ${words} words`);
});

test("upload validation: type, size, signature", () => {
  assert.throws(() => validateUpload(file("a.pdf", "hello world")), UserError);
  assert.throws(() => validateUpload(file("a.exe.txt", Buffer.from([0x4d, 0x5a, 0x00, 0x01]))), /binary/);
  assert.throws(() => validateUpload(file("a.docx", "not a zip")), /damaged/);
  const big = { originalname: "a.txt", size: 5 * 1024 * 1024 + 1, buffer: Buffer.alloc(1) };
  assert.throws(() => validateUpload(big), /over 5 MB/);
  assert.equal(validateUpload(file("A.TXT", "Some transcript text here")), ".txt");
});

test("vtt without header is rejected with a fix", async () => {
  await assert.rejects(extractText(file("x.vtt", "00:00:01.000 --> 00:00:02.000\nhello there everyone ok")), /WEBVTT header/);
});

test("txt with invalid UTF-8 explains how to fix it", async () => {
  await assert.rejects(extractText(file("x.txt", Buffer.from([0xff, 0xfe, 0x41, 0x80, 0x81]))), /UTF-8/);
});

test("sanitise: drops owners not in transcript and dates without evidence", () => {
  const transcript = "Ana: I'll send the deck by Friday.\nBen: Someone should fix the docs.";
  const out = sanitiseItems(
    [
      { task: "Send deck", owner: "Ana", due_date: "2026-11-27", due_date_evidence: "by Friday", priority: "high", source_quote: "I'll send the deck by Friday." },
      { task: "Fix docs", owner: "Carla", due_date: "2026-12-01", due_date_evidence: "next month", priority: "medium", source_quote: "Someone should fix the docs." },
      { task: "Bad date", owner: null, due_date: "2026-02-30", due_date_evidence: "by Friday", priority: "urgent", source_quote: "made up" },
      { task: "  ", owner: null, due_date: null, due_date_evidence: null, priority: "low", source_quote: "" },
    ],
    transcript
  );
  assert.equal(out.length, 3);
  assert.deepEqual([out[0].owner, out[0].due_date, out[0].quote_found], ["Ana", "2026-11-27", true]);
  assert.deepEqual([out[1].owner, out[1].due_date], [null, null]);
  assert.deepEqual([out[2].due_date, out[2].priority, out[2].quote_found], [null, "medium", false]);
  assert.ok(!("due_date_evidence" in out[0]));
});

test("db: stores meetings per user and never the transcript", () => {
  const db = openDb(":memory:");
  const m = createMeeting(db, {
    userId: "u1", title: "Sync", meetingDate: "2026-11-24", fileName: "s.vtt", summary: "Sum",
    items: [{ task: "A", owner: null, due_date: null, priority: "low", source_quote: "q" }],
  });
  assert.equal(listMeetings(db, "u1").length, 1);
  assert.equal(listMeetings(db, "u2").length, 0);
  assert.equal(getMeeting(db, "u2", m.id), null);
  const cols = db.prepare("PRAGMA table_info(meetings)").all().map((c) => c.name);
  assert.ok(!cols.some((c) => /transcript|raw|text/.test(c)));
  saveReviewedTasks(db, m.id, [
    { task: "B", owner: "Ana", owner_email: "ana@x.com", due_date: "2026-12-01", priority: "high", source_quote: "" },
    { task: "C", owner: null, owner_email: null, due_date: null, priority: "medium", source_quote: "" },
  ]);
  assert.deepEqual(getMeeting(db, "u1", m.id).tasks.map((t) => t.task), ["B", "C"]);
});

test("planner helpers", () => {
  assert.equal(toPlannerDue("2026-12-03"), "2026-12-03T12:00:00Z");
  assert.equal(toPlannerDue(null), undefined);
  assert.equal(percentToStatus(0), "Not started");
  assert.equal(percentToStatus(50), "In progress");
  assert.equal(percentToStatus(100), "Done");
});
