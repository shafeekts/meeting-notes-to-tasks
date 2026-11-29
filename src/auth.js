import { ConfidentialClientApplication, CryptoProvider, InteractionRequiredAuthError } from "@azure/msal-node";
import { config, LOGIN_SCOPES, GRAPH_SCOPES } from "./config.js";

// Microsoft tokens live only in this server process (MSAL's in-memory cache).
// The browser holds nothing but an HttpOnly session cookie.

let msal;
const crypto = new CryptoProvider();

function getMsal() {
  if (!msal) {
    const { clientId, tenantId, clientSecret } = config.entra;
    msal = new ConfidentialClientApplication({
      auth: {
        clientId,
        clientSecret,
        // Single-tenant: only work accounts from your own Microsoft Entra tenant can sign in.
        authority: `https://login.microsoftonline.com/${tenantId}`,
      },
    });
  }
  return msal;
}

const redirectUri = () => `${config.baseUrl}/auth/redirect`;

export function mountAuth(app) {
  app.get("/auth/signin", async (req, res, next) => {
    try {
      if (config.demoMode) {
        req.session.regenerate((err) => {
          if (err) return next(err);
          req.session.user = { id: "demo-user", name: "Demo founder", homeAccountId: null };
          res.redirect("/#upload");
        });
        return;
      }
      const { verifier, challenge } = await crypto.generatePkceCodes();
      const state = crypto.createNewGuid();
      req.session.pkce = { verifier, state };
      const url = await getMsal().getAuthCodeUrl({
        scopes: LOGIN_SCOPES,
        redirectUri: redirectUri(),
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
        state,
        prompt: "select_account",
      });
      res.redirect(url);
    } catch (err) {
      next(err);
    }
  });

  app.get("/auth/redirect", async (req, res, next) => {
    const pkce = req.session.pkce;
    if (req.query.error) {
      return res.redirect("/?error=" + encodeURIComponent(
        req.query.error === "consent_required" || req.query.error === "access_denied"
          ? "consent"
          : "signin"
      ));
    }
    if (!pkce || !req.query.code || req.query.state !== pkce.state) {
      return res.redirect("/?error=signin");
    }
    try {
      const result = await getMsal().acquireTokenByCode({
        code: String(req.query.code),
        scopes: LOGIN_SCOPES,
        redirectUri: redirectUri(),
        codeVerifier: pkce.verifier,
      });
      const claims = result.idTokenClaims || {};
      req.session.regenerate((err) => {
        if (err) return next(err);
        req.session.user = {
          id: `${claims.tid}:${claims.oid}`,
          name: claims.name || result.account?.name || "",
          homeAccountId: result.account.homeAccountId,
        };
        res.redirect("/#upload");
      });
    } catch (err) {
      console.error("Sign-in failed:", err.errorCode || err.message);
      res.redirect("/?error=signin");
    }
  });

  app.post("/auth/signout", (req, res) => {
    if (req.get("X-Requested-With") !== "fetch") return res.status(403).end();
    const homeAccountId = req.session.user?.homeAccountId;
    req.session.destroy(async () => {
      res.clearCookie("mnt.sid");
      if (homeAccountId && msal) {
        const cache = msal.getTokenCache();
        const account = await cache.getAccountByHomeId(homeAccountId);
        if (account) await cache.removeAccount(account);
      }
      if (config.demoMode) return res.json({ redirect: "/" });
      const logout = new URL(`https://login.microsoftonline.com/${config.entra.tenantId}/oauth2/v2.0/logout`);
      logout.searchParams.set("post_logout_redirect_uri", config.baseUrl + "/");
      res.json({ redirect: logout.toString() });
    });
  });
}

export function requireUser(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({ error: "Your session has ended. Sign in again to continue." });
  }
  next();
}

export async function getGraphToken(req) {
  const homeAccountId = req.session.user?.homeAccountId;
  const account = homeAccountId && (await getMsal().getTokenCache().getAccountByHomeId(homeAccountId));
  if (!account) {
    const e = new Error("reauth");
    e.reauth = true;
    throw e;
  }
  try {
    const result = await getMsal().acquireTokenSilent({ account, scopes: GRAPH_SCOPES });
    return result.accessToken;
  } catch (err) {
    if (err instanceof InteractionRequiredAuthError) {
      const e = new Error("reauth");
      e.reauth = true;
      throw e;
    }
    throw err;
  }
}
