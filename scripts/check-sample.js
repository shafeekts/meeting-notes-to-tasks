// Runs the real extraction on the sample transcript and checks it against the expected
// answers. Needs ANTHROPIC_API_KEY. Usage: npm run check-sample
import { readFileSync } from "node:fs";
import { extractText } from "../src/extract.js";
import { extractActionItems } from "../src/claude.js";

const vttPath = new URL("../samples/weekly-sync-2026-11-24.vtt", import.meta.url);
const expected = JSON.parse(readFileSync(new URL("../samples/weekly-sync-2026-11-24.expected.json", import.meta.url), "utf8"));
const buffer = readFileSync(vttPath);
const text = await extractText({ originalname: "weekly-sync.vtt", size: buffer.length, buffer });
console.log(`Transcript: ${text.split(/\s+/).length} words after VTT cleanup.\n`);

const result = await extractActionItems(text, { meetingDate: expected.meeting_date, title: "Weekly sync" });
const items = result.action_items;
const lower = (s) => (s || "").toLowerCase();
let problems = 0;
const used = new Set();

for (const exp of expected.action_items) {
  const idx = items.findIndex((it, i) => !used.has(i) && exp.match.every((w) => lower(it.task + " " + it.source_quote).includes(w)));
  if (idx === -1) {
    if (!exp.optional) { problems++; console.log(`MISSING   ${exp.match.join(" + ")}`); }
    continue;
  }
  used.add(idx);
  const it = items[idx];
  const ownerOk = exp.owner === null ? it.owner === null : lower(it.owner).includes(lower(exp.owner));
  const dateOk = it.due_date === exp.due_date;
  if (!ownerOk || !dateOk) problems++;
  console.log(`${ownerOk && dateOk ? "OK      " : "MISMATCH"}  ${it.task}  | owner ${it.owner ?? "Unassigned"} (want ${exp.owner ?? "null"}) | due ${it.due_date ?? "No date"} (want ${exp.due_date ?? "null"})`);
}
items.forEach((it, i) => {
  if (used.has(i)) return;
  const bad = expected.must_not_appear.some((w) => lower(it.task).includes(w));
  if (bad) problems++;
  console.log(`${bad ? "INVENTED" : "EXTRA   "}  ${it.task}  | owner ${it.owner ?? "Unassigned"} | due ${it.due_date ?? "No date"}`);
});
console.log(`\n${items.length} items returned, ${problems} problem(s).`);
process.exit(problems ? 1 : 0);
