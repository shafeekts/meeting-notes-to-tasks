// All secrets come from environment variables. Nothing secret is hard-coded here.

function required(name) {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Missing environment variable ${name}. Copy .env.example to .env and fill it in.`
    );
  }
  return value;
}

const demoMode = process.env.DEMO_MODE === "1";
if (demoMode && process.env.NODE_ENV === "production") {
  throw new Error("DEMO_MODE=1 is for local testing only. Remove it in production.");
}

export const config = {
  port: Number(process.env.PORT || 3000),
  baseUrl: process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`,
  isProduction: process.env.NODE_ENV === "production",
  demoMode,
  get sessionSecret() {
    return required("SESSION_SECRET");
  },
  databasePath: process.env.DATABASE_PATH || "./data/app.db",
  claudeModel: process.env.CLAUDE_MODEL || "claude-opus-5-5",
  // Read lazily so the app can start in demo mode without Microsoft credentials.
  get anthropicApiKey() {
    return required("ANTHROPIC_API_KEY");
  },
  get entra() {
    return {
      clientId: required("ENTRA_CLIENT_ID"),
      tenantId: required("ENTRA_TENANT_ID"),
      clientSecret: required("ENTRA_CLIENT_SECRET"),
    };
  },
};

// Least-privilege delegated Microsoft Graph scopes (checked against Graph docs, Nov 2026):
// - Tasks.ReadWrite: create Planner tasks (least privileged for POST /planner/tasks);
//   also covers listing plans and buckets and reading task status.
// - User.ReadBasic.All: look up a person by the email typed on the review screen
//   (GET /users/{upn}); User.Read only covers the signed-in user.
// - openid, profile, offline_access: sign-in and silent token refresh.
export const GRAPH_SCOPES = ["Tasks.ReadWrite", "User.ReadBasic.All"];
export const LOGIN_SCOPES = ["openid", "profile", "offline_access", ...GRAPH_SCOPES];

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
