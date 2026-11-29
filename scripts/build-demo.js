// Builds the static, browser-only demo in ./demo for GitHub Pages.
// Usage: npm run build-demo
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const out = new URL("demo/", root);
mkdirSync(out, { recursive: true });

let html = readFileSync(new URL("public/index.html", root), "utf8");
const replace = (from, to) => {
  if (!html.includes(from)) throw new Error(`build-demo: expected to find ${from} in index.html`);
  html = html.replace(from, to);
};
replace('<link rel="stylesheet" href="/app.css">', '<link rel="stylesheet" href="app.css">');
replace('<script type="module" src="/app.js"></script>', '<script src="demo-api.js"></script>\n  <script type="module" src="app.js"></script>');
replace('<title>Meeting notes to tasks</title>', '<title>Meeting notes to tasks (demo)</title>');
replace('href="/auth/signin">Sign in with Microsoft</a>', 'href="?signin=1">Try the demo</a>');
replace(
  '<main id="main">',
  `<main id="main">
    <p class="msg info demo-note">This is an online demo that runs only in your browser. A simple rule stands in for Claude, and tasks go to a pretend Planner. Nothing is uploaded. Try the <a href="sample-transcript.vtt" download>sample transcript</a>, and use priya@contoso.com as an owner email to see a match.</p>`
);

writeFileSync(new URL("index.html", out), html);
copyFileSync(new URL("public/app.css", root), new URL("app.css", out));
copyFileSync(new URL("public/app.js", root), new URL("app.js", out));
copyFileSync(new URL("public/background.jpg", root), new URL("background.jpg", out));
copyFileSync(new URL("demo-src/demo-api.js", root), new URL("demo-api.js", out));
copyFileSync(new URL("samples/weekly-sync-2026-11-24.vtt", root), new URL("sample-transcript.vtt", out));
console.log("Demo built in ./demo");
