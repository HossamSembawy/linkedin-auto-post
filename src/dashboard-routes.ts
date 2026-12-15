import express, { Router, type Request, type Response } from "express";
import multer from "multer";
import type { AppDeps } from "./app";
import { DAY_MS } from "./clock";
import type { SessionPayload } from "./auth-routes";
import { CARD_TEMPLATES, isCardTemplate } from "./card";
import { editableSlot, editDraft, MAX_UPLOAD_BYTES, regenerateCard, regenerateDraft, swapTopic, uploadCard, type EditResult } from "./editing";
import { imageType } from "./image";
import { approveSlot, getCard, getSlot, listPublished, listQueue, skipSlot, unapproveSlot } from "./slots";
import { loadTokenStatus } from "./token-store";
import { addTopic, deleteTopic, editTopic, listTopics, toggleTopic, type TopicChange } from "./topics";
import { loadProfile, parseProfileForm, saveProfile } from "./settings";
import { dashboardPage, editPage, historyPage, messagePage, settingsPage, topicsPage } from "./views";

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

  const CONFLICT = "This can't be changed any more: it isn't awaiting approval or approved, or its time has passed.";
  const idParam = (req: Request) => {
    const id = Number(req.params.id);
    return Number.isInteger(id) ? id : null;
  };

  /** Turns the outcome of a change into a response; failures never leave a half-changed slot. */
  const respond = (res: Response, result: EditResult) => {
    switch (result.status) {
      case "ok":
        res.redirect("/dashboard");
        return;
      case "conflict":
        res.status(409).type("text").send(CONFLICT);
        return;
      case "no-topic":
        res.status(409).type("text").send("No unused topics left to swap to. Add more topics.");
        return;
      case "rejected":
        res.status(422).type("html").send(
          messagePage("Not changed", ["The new draft did not pass the safety check, so the slot keeps its current draft:", ...result.reasons]),
        );
    }
  };

  /** Runs a change that calls the AI; an AI failure is reported, never left as an unhandled rejection. */
  const attempt = async (res: Response, change: () => Promise<EditResult>) => {
    try {
      respond(res, await change());
    } catch (err) {
      console.error("changing a draft failed", err);
      res.status(502).type("html").send(
        messagePage("Not changed", [`The AI service failed (${err instanceof Error ? err.message : String(err)}). The slot keeps its current draft.`]),
      );
    }
  };

  router.get("/dashboard/slots/:id/edit", async (req, res) => {
    const id = idParam(req);
    const slot = id === null ? null : await editableSlot(deps.db, id, deps.clock.now());
    if (!slot?.draftText) {
      res.status(409).type("text").send(CONFLICT);
      return;
    }
    res.type("html").send(editPage({ id: slot.id, scheduledAt: slot.scheduledAt, text: slot.draftText, errors: [] }));
  });

  router.post("/dashboard/slots/:id/edit", express.urlencoded({ extended: false, limit: "50kb" }), async (req, res) => {
    const id = idParam(req);
    const text = typeof req.body?.text === "string" ? req.body.text : "";
    const result = id === null ? ({ status: "conflict" } as const) : await editDraft(deps.db, id, text, deps.clock);
    if (result.status === "rejected" && id !== null) {
      const slot = await getSlot(deps.db, id);
      res.status(422).type("html").send(editPage({ id, scheduledAt: slot!.scheduledAt, text, errors: result.reasons }));
      return;
    }
    respond(res, result);
  });

  router.post("/dashboard/slots/:id/regenerate", async (req, res) => {
    const id = idParam(req);
    await attempt(res, async () => (id === null ? { status: "conflict" } : regenerateDraft(deps.db, deps.adapters.llm, id, deps.clock)));
  });

  router.post("/dashboard/slots/:id/swap-topic", async (req, res) => {
    const id = idParam(req);
    await attempt(res, async () => (id === null ? { status: "conflict" } : swapTopic(deps.db, deps.adapters.llm, id, deps.clock)));
  });

  router.get("/dashboard/slots/:id/card.png", async (req, res) => {
    const id = idParam(req);
    const card = id === null ? null : await getCard(deps.db, id);
    if (!card) {
      res.status(404).type("text").send("No card.");
      return;
    }
    // The card can be regenerated under the same address, so it must never be cached.
    res.set("cache-control", "no-store").type(imageType(card.png) ?? "png").send(card.png);
  });

  const receiveImage = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 4, fieldSize: 2_000 } }).single("image");

  router.post(
    "/dashboard/slots/:id/upload",
    (req, res, next) =>
      receiveImage(req, res, (err: unknown) => {
        if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
          res.status(413).type("html").send(messagePage("Not changed", [`That image is too large. The limit is ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`]));
        } else if (err) {
          res.status(422).type("html").send(messagePage("Not changed", ["The upload could not be read. Choose a PNG or JPEG image and describe it."]));
        } else {
          next();
        }
      }),
    async (req, res) => {
      const id = idParam(req);
      const altText = typeof req.body?.altText === "string" ? req.body.altText : "";
      const result = id === null ? ({ status: "conflict" } as const) : await uploadCard(deps.db, id, { bytes: req.file?.buffer, altText }, deps.clock);
      if (result.status === "rejected") {
        res.status(422).type("html").send(messagePage("Not changed", ["The image was not used:", ...result.reasons]));
        return;
      }
      respond(res, result);
    },
  );

  router.post("/dashboard/slots/:id/card", express.urlencoded({ extended: false, limit: "1kb" }), async (req, res) => {
    const id = idParam(req);
    const asked = typeof req.body?.template === "string" ? req.body.template : undefined;
    if (asked !== undefined && !isCardTemplate(asked)) {
      res.status(422).type("html").send(messagePage("Not changed", [`Unknown card type. Choose one of: ${CARD_TEMPLATES.join(", ")}.`]));
      return;
    }
    await attempt(res, async () =>
      id === null ? { status: "conflict" } : regenerateCard(deps.db, deps.adapters.llm, id, deps.clock, asked),
    );
  });

  router.post("/dashboard/slots/:id/unapprove", async (req, res) => {
    const id = idParam(req);
    respond(res, { status: id !== null && (await unapproveSlot(deps.db, id, deps.clock.now())) ? "ok" : "conflict" });
  });

  router.post("/dashboard/slots/:id/skip", async (req, res) => {
    const id = idParam(req);
    const skipped = id !== null && (await skipSlot(deps.db, id, deps.clock.now(), "Skipped by the owner."));
    respond(res, { status: skipped ? "ok" : "conflict" });
  });

  router.get("/dashboard/settings", async (req, res) => {
    res.type("html").send(settingsPage({ profile: await loadProfile(deps.db), errors: [], saved: req.query.saved === "1" }));
  });

  // Generous: 5 samples of 3000 Arabic characters are about 90 KB once form-encoded.
  router.post("/dashboard/settings", express.urlencoded({ extended: false, limit: "300kb" }), async (req, res) => {
    const parsed = parseProfileForm(req.body ?? {});
    if (!parsed.ok) {
      res.status(422).type("html").send(settingsPage({ profile: parsed.typed, errors: parsed.errors, saved: false }));
      return;
    }
    await saveProfile(deps.db, parsed.profile);
    res.redirect("/dashboard/settings?saved=1");
  });

  router.get("/dashboard/topics", async (_req, res) => {
    res.type("html").send(topicsPage({ topics: await listTopics(deps.db) }));
  });

  const topicResult = (res: Response, result: TopicChange) => {
    if (result.ok) res.redirect("/dashboard/topics");
    else res.status(result.status).type("html").send(messagePage("Topic not changed", [result.message]));
  };
  const form = express.urlencoded({ extended: false, limit: "10kb" });
  const textOf = (req: Request) => (typeof req.body?.text === "string" ? req.body.text : "");

  router.post("/dashboard/topics", form, async (req, res) => topicResult(res, await addTopic(deps.db, textOf(req))));
  const NO_SUCH_TOPIC: TopicChange = { ok: false, status: 404, message: "No such topic." };
  const onTopic = (change: (id: number, req: Request) => Promise<TopicChange>) => async (req: Request, res: Response) => {
    const id = idParam(req);
    topicResult(res, id === null ? NO_SUCH_TOPIC : await change(id, req));
  };
  router.post("/dashboard/topics/:id/edit", form, onTopic((id, req) => editTopic(deps.db, id, textOf(req))));
  router.post("/dashboard/topics/:id/toggle", onTopic((id) => toggleTopic(deps.db, id)));
  router.post("/dashboard/topics/:id/delete", onTopic((id) => deleteTopic(deps.db, id)));

  router.get("/dashboard/history", async (_req, res) => {
    res.type("html").send(historyPage({ posts: await listPublished(deps.db) }));
  });

  return router;
}
