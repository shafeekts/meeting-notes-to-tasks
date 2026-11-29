# Meeting notes to tasks

**Live demo (runs in your browser only, with a stand-in for Claude and a pretend Planner):** https://shafeekts.github.io/meeting-notes-to-tasks/demo/

A small, mobile-first web app for one signed-in user. Upload a meeting transcript (.txt, .vtt or .docx, up to 5 MB). Claude finds the action items, you review and edit them, and the app creates one Microsoft Planner task per approved item in the plan and bucket you choose.

## Run it

You need Node.js 22.13 or later. The app uses the built-in `node:sqlite`; Node 24 is tested.

```powershell
npm install
```

```powershell
Copy-Item .env.example .env
```

Fill in `.env` (see below), then:

```powershell
npm start
```

Open http://localhost:3000.

To try the screens without Microsoft or Claude credentials, run in demo mode. It uses a fake sign-in, an in-memory Planner and canned results. Demo mode refuses to start when `NODE_ENV=production`.

```powershell
$env:DEMO_MODE="1"; $env:SESSION_SECRET="any-long-random-string"; npm start
```

Other commands:

```powershell
npm test
```

```powershell
npm run check-sample
```

`npm test` runs the unit tests. `npm run check-sample` sends the 2,000-word sample transcript to Claude and checks the result against the expected answers. It needs `ANTHROPIC_API_KEY`.

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | yes | Claude API key. Read on the server only. |
| `ENTRA_TENANT_ID` | yes | Your Microsoft Entra tenant ID |
| `ENTRA_CLIENT_ID` | yes | Application (client) ID of the app registration |
| `ENTRA_CLIENT_SECRET` | yes | Client secret of the app registration |
| `SESSION_SECRET` | yes | Long random string that signs the session cookie |
| `BASE_URL` | yes in production | Public URL of the app, for example `https://tasks.example.com` |
| `PORT` | no | Default 3000 |
| `DATABASE_PATH` | no | SQLite file. Default `./data/app.db` |
| `NODE_ENV` | no | Set to `production` behind HTTPS to turn on Secure cookies and HTTPS upgrades |
| `CLAUDE_MODEL` | no | Default `claude-opus-5-5` |
| `DEMO_MODE` | no | `1` for local UI testing only |

## Microsoft Entra ID setup

1. In the Entra admin centre, go to App registrations, then New registration.
2. Supported account types: accounts in this organisational directory only.
3. Redirect URI: platform Web, value `BASE_URL/auth/redirect` (for example `http://localhost:3000/auth/redirect`).
4. Under Certificates & secrets, create a client secret and put it in `ENTRA_CLIENT_SECRET`.
5. Under API permissions, add these Microsoft Graph delegated permissions:
   - `Tasks.ReadWrite`: create Planner tasks and read their status. Microsoft lists it as the least-privileged permission for creating a task, and it also covers listing plans and buckets.
   - `User.ReadBasic.All`: look up a person by the exact email typed on the review screen. `User.Read` only covers the signed-in user.
   - `openid`, `profile` and `offline_access` for sign-in and token refresh.

Neither Graph permission is marked as needing admin consent. Many tenants block user consent anyway, so you may need an admin to select "Grant admin consent". If sign-in returns to the first screen with a consent message, that is the cause.

Permission names were checked against the Microsoft Graph v1.0 reference pages for Create plannerTask, List plans, List buckets and Get user in November 2026.

## How it works

- **Upload:** the server validates the extension, size (5 MB) and content signature. `.vtt` loses its header, cue numbers, timestamps and NOTE blocks but keeps speaker names. `.docx` becomes plain text through mammoth. The upload is held in memory only and discarded after extraction. The transcript is never written to disk or the database.
- **Claude:** the server calls Claude with structured outputs, so the reply always matches the `{summary, action_items[]}` schema. Claude is told never to invent an owner or a date. The server then checks independently:
  - An owner is kept only if that name appears in the transcript.
  - A due date is kept only if it is a real date and the deadline words Claude cites appear in the transcript.
  - A quote that isn't found word for word is flagged on the review screen.

  Server-side refusal fallbacks are on (`fallbacks: "default"`), so if Claude declines a request it is retried on a fallback model.
- **Owners:** an owner is assigned in Planner only when you type their work email and Graph finds that exact user. Otherwise the task is created unassigned and the app shows a warning before and after sending.
- **Planner:** each task is created with its title, bucket, due date and priority (high = important, medium = medium, low = low). The due date is sent as noon UTC so it shows on the same day in Planner for time zones from UTC−11 to UTC+11.
- **History:** lists all meetings and tasks with status and an overdue flag. Changing a status in the app updates Planner. "Refresh status from Planner" pulls changes made in Planner.
- **Push log:** every send is recorded in `planner_pushes` (user, time, task count, plan, bucket).

## Security

- Secrets come only from environment variables. The Claude API key and Microsoft tokens never reach the browser. Tokens stay in the server's in-memory MSAL cache, and the browser holds only an HttpOnly, SameSite=Lax session cookie.
- All transcript and AI text is rendered with `textContent` or form values, never `innerHTML`. A strict Content Security Policy allows scripts from the app's own origin only.
- State-changing requests need an `X-Requested-With` header, which blocks cross-site form posts.
- Sign-in uses the authorisation-code flow with PKCE against a single tenant.

## Data stored

The SQLite tables are:

- `meetings`: id, user_id, title, meeting_date, file_name, summary, created_at
- `tasks`: id, meeting_id, task, owner, owner_email, due_date, priority, status, planner_task_id, source_quote
- `planner_pushes`: user_id, pushed_at, task_count, plan_id, bucket_id

## Known limits in version 1

- Sessions and Microsoft tokens are kept in memory, so restarting the server signs you out. That is fine for one user. For hosting, use a persistent session store and MSAL cache.
- The source quote isn't copied into the Planner task's description, because that needs an extra request to the task details.
- Tasks are created one at a time. Ten meetings a week is well within Planner's limits.
