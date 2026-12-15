import { Router } from "express";
import type { AppDeps } from "./app";
import { DAY_MS } from "./clock";
import type { SessionPayload } from "./auth-routes";
import { approveSlot, listPublished, listQueue } from "./slots";
import { loadTokenStatus } from "./token-store";
import { dashboardPage, historyPage } from "./views";

/** Owner-only pages. Mount after authRoutes, which guards everything under /dashboard. */
export function dashboardRoutes(deps: AppDeps): Router {
  const router = Router();

  router.get("/dashboard", async (_req, res) => {
    const session = res.locals.session as SessionPayload;
    const now = deps.clock.now();
    const token = await loadTokenStatus(deps.db);
    const tokenDaysLeft = token ? Math.max(0, Math.ceil((token.expiresAt.getTime() - now.getTime()) / DAY_MS)) : null;
    const queue = await listQueue(deps.db, now);
    res
      .type("html")
      .send(dashboardPage({ ownerName: session.name, tokenDaysLeft, tokenRejected: !!token?.invalidatedAt, queue }));
  });

  router.post("/dashboard/slots/:id/approve", async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || !(await approveSlot(deps.db, id, deps.clock.now()))) {
      res.status(409).type("text").send("This draft can't be approved: it isn't awaiting approval, or its time has passed.");
      return;
    }
    res.redirect("/dashboard");
  });

  router.get("/dashboard/history", async (_req, res) => {
    res.type("html").send(historyPage({ posts: await listPublished(deps.db) }));
  });

  return router;
}
