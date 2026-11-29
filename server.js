import express from "express";
import session from "express-session";
import helmet from "helmet";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { config } from "./src/config.js";
import { openDb } from "./src/db.js";
import { mountAuth } from "./src/auth.js";
import { apiRouter } from "./src/routes.js";
import { UserError } from "./src/extract.js";

const here = dirname(fileURLToPath(import.meta.url));
const app = express();
const database = openDb(config.databasePath);

if (config.isProduction) app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        imgSrc: ["'self'", "data:"],
        connectSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        upgradeInsecureRequests: config.isProduction ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
  })
);

app.use(
  session({
    name: "mnt.sid",
    secret: config.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: config.isProduction,
      maxAge: 8 * 60 * 60 * 1000,
    },
  })
);

app.use(express.json({ limit: "512kb" }));

mountAuth(app);
app.use("/api", apiRouter(database));
app.use("/api", (req, res) => res.status(404).json({ error: "That address doesn't exist. Reload the app and try again." }));
app.use(express.static(join(here, "public"), { index: "index.html", maxAge: 0 }));

app.use((err, req, res, _next) => {
  if (err instanceof UserError) return res.status(err.status).json({ error: err.message });
  if (err.type === "entity.too.large") {
    return res.status(413).json({ error: "Too much data in one request. Send fewer tasks at a time." });
  }
  console.error(err);
  res.status(500).json({ error: "Something went wrong on the server. Try again; if it keeps happening, restart the app." });
});

app.listen(config.port, () => {
  console.log(`Meeting Notes to Tasks running at ${config.baseUrl}${config.demoMode ? " (demo mode)" : ""}`);
});
