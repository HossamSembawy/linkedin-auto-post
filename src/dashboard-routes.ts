import { Router } from "express";
import type { AppDeps } from "./app";
import type { SessionPayload } from "./auth-routes";
import { listQueue } from "./slots";
import { loadTokenExpiry } from "./token-store";
import { dashboardPage } from "./views";

const DAY_MS = 24 * 3600 * 1000;

/** Owner-only pages. Mount after authRoutes, which guards everything under /dashboard. */
export function dashboardRoutes(deps: AppDeps): Router {
  const router = Router();

  router.get("/dashboard", async (_req, res) => {
    const session = res.locals.session as SessionPayload;
    const now = deps.clock.now();
    const expiresAt = await loadTokenExpiry(deps.db);
    const tokenDaysLeft = expiresAt ? Math.max(0, Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS)) : null;
    const queue = await listQueue(deps.db, now);
    res.type("html").send(dashboardPage({ ownerName: session.name, tokenDaysLeft, queue }));
  });

  return router;
}
