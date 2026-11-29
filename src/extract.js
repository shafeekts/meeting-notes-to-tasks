import mammoth from "mammoth";
import { MAX_UPLOAD_BYTES } from "./config.js";

export class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const ALLOWED = [".txt", ".vtt", ".docx"];

function extensionOf(name) {
  const m = /\.[^.]+$/.exec(name || "");
  return m ? m[0].toLowerCase() : "";
}

function decodeUtf8(buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer).replace(/^﻿/, "");
  } catch {
    throw new UserError(
      "This file isn't readable text. Save it as UTF-8 text (in Notepad: File > Save as > Encoding: UTF-8) and upload it again."
    );
  }
}

// Server-side validation of type (extension + content signature) and size.
export function validateUpload(file) {
  if (!file) throw new UserError("Choose a .txt, .vtt or .docx file, then upload it.");
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new UserError("This file is over 5 MB. Remove attachments or split the transcript, then try again.");
  }
  if (file.size === 0) throw new UserError("This file is empty. Export the transcript again and upload the new file.");
  const ext = extensionOf(file.originalname);
  if (!ALLOWED.includes(ext)) {
    throw new UserError("Only .txt, .vtt and .docx files work. Export the transcript in one of those formats.");
  }
  const buf = file.buffer;
  if (ext === ".docx") {
    // A .docx is a ZIP archive: it must start with "PK\x03\x04".
    if (!(buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04)) {
      throw new UserError("This .docx file is damaged or isn't a Word document. Open it in Word, save it again, and upload it.");
    }
  } else if (buf.includes(0)) {
    throw new UserError("This file contains binary data, not text. Export the transcript as plain text and try again.");
  }
  return ext;
}

// Removes the WEBVTT header, cue numbers, timestamps, NOTE/STYLE/REGION blocks and
// markup tags, keeping speaker voice tags as "Name: text".
export function vttToText(raw) {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let skipBlock = false;
  const timing = /^\s*(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}\s+-->\s+(\d{1,2}:)?\d{2}:\d{2}[.,]\d{3}/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed === "") {
      skipBlock = false;
      continue;
    }
    if (skipBlock) continue;
    if (i === 0 && trimmed.startsWith("WEBVTT")) {
      skipBlock = true; // header block runs until the first blank line
      continue;
    }
    if (/^(NOTE|STYLE|REGION)(\s|$)/.test(trimmed)) {
      skipBlock = true;
      continue;
    }
    if (timing.test(trimmed)) continue;
    // A cue identifier sits on the line directly before a timing line.
    if (i + 1 < lines.length && timing.test(lines[i + 1].trim())) continue;
    let text = trimmed.replace(/<v(?:\.[^\s>]+)?\s+([^>]+)>/g, "$1: ");
    text = text.replace(/<\/?[^>]+>/g, "");
    text = text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
    text = text.replace(/\s+/g, " ").trim();
    if (text) out.push(text);
  }
  // Merge consecutive lines from the same speaker so the text reads naturally.
  const merged = [];
  for (const line of out) {
    const m = /^([^:]{1,60}):\s(.*)$/.exec(line);
    const prev = merged[merged.length - 1];
    if (m && prev && prev.speaker === m[1]) prev.text += " " + m[2];
    else if (!m && prev) prev.text += " " + line;
    else merged.push(m ? { speaker: m[1], text: m[2] } : { speaker: null, text: line });
  }
  return merged.map((l) => (l.speaker ? `${l.speaker}: ${l.text}` : l.text)).join("\n");
}

export async function extractText(file) {
  const ext = validateUpload(file);
  let text;
  if (ext === ".docx") {
    try {
      const result = await mammoth.extractRawText({ buffer: file.buffer });
      text = result.value;
    } catch {
      throw new UserError("This .docx file couldn't be read. Open it in Word, save it again, and upload it.");
    }
  } else {
    text = decodeUtf8(file.buffer);
    if (ext === ".vtt") {
      if (!/^\s*WEBVTT/.test(text)) {
        throw new UserError("This .vtt file is missing its WEBVTT header. Download the transcript again from Teams or Zoom.");
      }
      text = vttToText(text);
    }
  }
  text = text.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length < 20) {
    throw new UserError("This file has almost no text. Check you exported the full transcript and try again.");
  }
  return text;
}
