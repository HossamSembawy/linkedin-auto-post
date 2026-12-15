# linkedin-auto-post

An approve-then-post LinkedIn scheduler. It drafts three posts a week with Claude, checks them, and publishes only the ones the owner approves, at 09:00 Cairo time. It runs entirely on free tiers.

**See it in 30 seconds, with no accounts or keys:**

```bash
npm install
npm run demo        # then open http://localhost:3000 and click "Sign in with LinkedIn" (it is pretend)
```

The demo is the real app on an in-memory database, with pretend LinkedIn, Claude, GitHub and Telegram, and a week of drafts already waiting. Nothing leaves your machine.

## The problem

I am a fresh software engineering graduate looking for junior backend roles. Recruiters do not find me because I rarely post, and posting well and consistently takes time I would rather spend building. I wanted regular, short, informative posts that show what I know.

## Why every post is approved by hand

LinkedIn's API Terms of Use (section 3.1, item 26) forbid using the API to automate posting, and its User Agreement (section 3.6) says members should review AI-generated content before sharing it. Fully unattended posting would put the account at risk right when it matters. So the app drafts, and a human approves:

- Nothing is ever published unless the owner approved that exact text.
- A slot that is not approved by its time is skipped, never published late.
- Reviewing the whole week takes about two minutes: preview, edit, regenerate, approve or skip.

## What it does

- **Plans three posts a week:** Sunday and Tuesday on backend and AI-workflow topics, Wednesday on the hs.dhikr project (written from that week's commit messages). All at 09:00 Africa/Cairo, correct across daylight saving.
- **Drafts on Friday 18:00 Cairo.** Each draft passes deterministic rules (80 to 150 words, exactly three hashtags, banned phrases, no links in topic posts) and then a second AI review. A failing draft is rewritten twice with the reasons, then skipped with the reason shown.
- **Draws an image card** for each post (takeaway, code or diagram) with Satori and resvg, or uses a screenshot the owner uploads.
- **Messages the owner on Telegram** when drafts are ready, the morning of an unapproved slot, and when anything fails.
- **Publishes only approved posts** through the official LinkedIn Posts and Images APIs, and alerts when the LinkedIn token is about to expire.
- **Dashboard:** queue with a LinkedIn-style preview, history, topics (about 60 seeded), and settings for target role and writing samples.

## Architecture

```mermaid
flowchart LR
    cron["cron-job.org<br/>every 15 min"] -->|"POST /cron/tick<br/>x-cron-secret"| app
    owner(("Owner")) -->|"dashboard (LinkedIn sign-in)"| app

    subgraph app["Express app on Render (free)"]
        jobs["Job runner<br/>run-once claims"]
        dash["Dashboard routes"]
        rules["Post rules + AI review"]
        card["Card renderer<br/>Satori + resvg"]
    end

    jobs --> rules
    rules --> card
    app <-->|"Drizzle"| db[("Neon Postgres<br/>(free)")]
    app -->|"drafts, reviews, cards"| claude["Claude API"]
    app -->|"commit messages (read-only token)"| gh["GitHub: hs-dhikr repo"]
    app -->|"approved posts + images"| li["LinkedIn Posts / Images API"]
    app -->|"notifications"| tg["Telegram bot"]
```

How the pieces fit:

- **One tick endpoint.** cron-job.org calls `POST /cron/tick` every 15 minutes. Each tick works out which jobs are due (plan the week, draft, remind, publish, warn about token expiry). A job key is claimed once in the database, so a job never runs twice, even if ticks overlap.
- **Slots are a small state machine:** `planned → drafting → awaiting_approval → approved → publishing → published`, with `skipped`, `missed` and `failed` as exits. Publishing claims `approved → publishing` atomically, and a post that went live is never marked failed.
- **Ports and adapters.** LinkedIn, Claude, GitHub and Telegram sit behind small interfaces (`src/linkedin.ts`, `src/llm.ts`, `src/github.ts`, `src/telegram.ts`). The app is built in one place (`createApp`), so tests wire fakes and production wires the real adapters.
- **Free-tier friendly.** Render's free service sleeps when idle and the tick wakes it; migrations run on every start.

## Stack

TypeScript on Node 22, Express 5, Drizzle ORM with Postgres (Neon in production, PGlite in tests), the Anthropic SDK (Claude Opus 5.5) for drafting and review, Satori and resvg for image cards, Vitest and Supertest for tests. Hosting: Render, Neon and cron-job.org, all on free plans.

## Running the tests

```bash
npm install
npm test            # the whole suite, on an in-memory database; no accounts or keys needed
npm run typecheck
npm run lint
```

Tests go through the app's public edges: HTTP requests against the real app with a fake clock, fake LinkedIn, fake Claude, fake GitHub and fake Telegram, plus each real adapter against a small local fake server.

## Deploying it yourself (free tiers)

You need accounts that only you can create (Neon, Render, LinkedIn developer, Telegram, GitHub, Anthropic, cron-job.org), so setup is a guided wizard:

```bash
npm run setup       # asks for each value, writes .env, and tells you exactly what to click
```

The wizard never asks you to pay for anything. You add Claude API credit yourself, if you choose to, and you can skip Render's optional card prompt. The Render settings are in [`render.yaml`](render.yaml); the variables are listed in [`.env.example`](.env.example).

After deploying, check it from outside:

```bash
npm run smoke -- https://your-app.onrender.com
```

It confirms the health endpoint answers, the tick endpoint rejects a wrong secret, the dashboard requires sign-in, and LinkedIn sign-in starts with the right redirect URL. Then sign in once yourself to finish.

Secrets live only in `.env` (git-ignored) and in Render's environment; production cookies are `Secure` whenever `BASE_URL` is `https`.

## Limitations worth knowing

- The real LinkedIn, Claude, GitHub and Telegram APIs are exercised in tests only against fakes and local fake servers, so the first live run is the real integration test.
- A LinkedIn access token lasts about 60 days; the app warns at 7 and 2 days, and signing in again renews it.
- It is a single-owner app by design.
