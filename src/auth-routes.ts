import { randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import type { AppDeps } from "./app";
import { DAY_MS } from "./clock";
import { parseCookies, sign, verify } from "./session";
import { saveAccessToken } from "./token-store";
import { loginPage } from "./views";

const SESSION_COOKIE = "session";
const STATE_COOKIE = "oauth_state";
const SESSION_LIFETIME_MS = 7 * DAY_MS;
const STATE_LIFETIME_MS = 10 * 60 * 1000;

export interface SessionPayload {
  sub: string;
  name: string;
  exp: number;
}

export function authRoutes(deps: AppDeps): Router {
  const { adapters, clock, config } = deps;
  const router = Router();
  const redirectUri = `${config.baseUrl}/auth/linkedin/callback`;

  const cookieOptions = (maxAgeMs: number) => ({
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: "lax" as const,
    maxAge: maxAgeMs,
    path: "/",
  });

  const ownerSession = (req: Request): SessionPayload | null => {
    const raw = parseCookies(req.header("cookie"))[SESSION_COOKIE];
    const session = verify<SessionPayload>(raw, config.sessionSecret);
    if (!session || session.sub !== config.ownerLinkedinSub) return null;
    return session.exp > clock.now().getTime() ? session : null;
  };

  /** Guards dashboard routes: no owner session means back to login. */
  const requireOwner = (req: Request, res: Response, next: () => void) => {
    const session = ownerSession(req);
    if (!session) {
      res.redirect("/login");
      return;
    }
    res.locals.session = session;
    next();
  };

  router.get("/login", (_req, res) => void res.type("html").send(loginPage()));

  router.get("/auth/linkedin", (_req, res) => {
    const state = randomBytes(16).toString("hex");
    res.cookie(STATE_COOKIE, sign({ state }, config.sessionSecret), cookieOptions(STATE_LIFETIME_MS));
    res.redirect(adapters.linkedin.authorizeUrl(state, redirectUri));
  });

  router.get("/auth/linkedin/callback", async (req, res) => {
    const pending = verify<{ state: string }>(
      parseCookies(req.header("cookie"))[STATE_COOKIE],
      config.sessionSecret,
    );
    const code = typeof req.query.code === "string" ? req.query.code : undefined;
    if (!pending || !code || req.query.state !== pending.state) {
      res.status(400).type("text").send("Invalid sign-in attempt. Start again from /login.");
      return;
    }
    res.clearCookie(STATE_COOKIE, cookieOptions(0));

    let login;
    try {
      login = await adapters.linkedin.exchangeCode(code, redirectUri);
    } catch (err) {
      console.error("LinkedIn sign-in failed", err);
      res
        .status(502)
        .type("html")
        .send('<p>LinkedIn sign-in failed. <a href="/login">Try again</a>.</p>');
      return;
    }
    if (login.memberId !== config.ownerLinkedinSub) {
      // Lets the owner find their own member ID in the logs during first-time setup (it is not a secret).
      console.log(`rejected LinkedIn sign-in from member ID ${login.memberId}; set OWNER_LINKEDIN_SUB to it if that is you`);
      res.status(403).type("text").send("This LinkedIn account is not allowed to use this app.");
      return;
    }

    const issuedAt = clock.now();
    await saveAccessToken(deps.db, config.tokenEncryptionKey, {
      accessToken: login.accessToken,
      issuedAt,
      expiresAt: new Date(issuedAt.getTime() + login.expiresInSeconds * 1000),
    });

    const session: SessionPayload = {
      sub: login.memberId,
      name: login.name,
      exp: clock.now().getTime() + SESSION_LIFETIME_MS,
    };
    res.cookie(SESSION_COOKIE, sign(session, config.sessionSecret), cookieOptions(SESSION_LIFETIME_MS));
    res.redirect("/dashboard");
  });

  router.post("/logout", (_req, res) => {
    res.clearCookie(SESSION_COOKIE, cookieOptions(0));
    res.redirect("/login");
  });

  router.get("/", (_req, res) => void res.redirect("/dashboard"));

  // Everything under /dashboard needs the owner. This router is mounted before the dashboard
  // routes, so they inherit the guard and have nothing to remember.
  router.use("/dashboard", requireOwner);

  return router;
}
