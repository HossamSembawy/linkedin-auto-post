import { formatCairoSlot } from "./cairo-time";
import { linkedinPostUrl } from "./linkedin";
import { splitPreview } from "./preview";
import { CARD_TEMPLATES, type CardTemplate } from "./card";
import { LOW_TOPIC_THRESHOLD, type TopicRow } from "./topics";
import { MAX_SAMPLES, MIN_SAMPLES, type DraftingProfile } from "./settings";
import { EDITABLE_STATES, type PublishedPost, type QueueItem } from "./slots";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

type NavPage = "queue" | "history" | "topics" | "settings";

const NAV_ITEMS: [NavPage, string, string][] = [
  ["queue", "/dashboard", "Queue"],
  ["history", "/dashboard/history", "History"],
  ["topics", "/dashboard/topics", "Topics"],
  ["settings", "/dashboard/settings", "Settings"],
];

/** The bar every signed-in page starts with; the current page is marked for sight and for screen readers. */
const topbar = (current: NavPage | undefined) =>
  current === undefined
    ? ""
    : `<header class="topbar"><div class="topbar-inner"><a class="brand" href="/dashboard">linkedin-auto-post</a><nav class="nav" aria-label="Main">${NAV_ITEMS.map(
        ([key, href, label]) => `<a href="${href}"${key === current ? ' aria-current="page"' : ""}>${label}</a>`,
      ).join("")}</nav></div></header>`;

function page(title: string, body: string, current?: NavPage): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f4f2ee; --surface: #fff; --surface-2: #f6f8fa; --ink: #1b1f23; --muted: #566069; --line: #d5dbe1;
    --accent: #0a66c2; --accent-ink: #fff; --link: #0a66c2;
    --wait-bg: #fff1cc; --wait-ink: #6b4500; --ok-bg: #d9f2e0; --ok-ink: #0f5a25;
    --bad-bg: #fde4e1; --bad-ink: #a3200f; --done-bg: #e8ecef; --done-ink: #3f4952; --live-bg: #dbeafe; --live-ink: #0b4f9c;
    --radius: .75rem; --focus: #0a66c2;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #12161a; --surface: #1b2127; --surface-2: #232b32; --ink: #e8ecef; --muted: #a0abb5; --line: #323c45;
      --accent: #2b7fd4; --accent-ink: #fff; --link: #7ab8f5;
      --wait-bg: #3d3010; --wait-ink: #f6d68a; --ok-bg: #153a22; --ok-ink: #8fdca7;
      --bad-bg: #4a1d19; --bad-ink: #ffb3a9; --done-bg: #2b343c; --done-ink: #c3ccd4; --live-bg: #172f4d; --live-ink: #a9cffa;
      --focus: #7ab8f5;
    }
  }
  * { box-sizing: border-box; }
  body { font: 1rem/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; margin: 0; color: var(--ink); background: var(--bg); }
  a { color: var(--link); }
  h1 { font-size: 1.5rem; line-height: 1.25; margin: 1.25rem 0 .5rem; }
  h2 { font-size: 1.125rem; line-height: 1.3; margin: 0; }
  p { margin: .5rem 0; }
  main { max-width: 46rem; margin: 0 auto; padding: 0 1rem 3rem; }
  :focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
  .skip { position: absolute; left: -999px; } .skip:focus { left: 1rem; top: 1rem; background: var(--surface); padding: .5rem; z-index: 2; }

  .topbar { background: var(--surface); border-bottom: 1px solid var(--line); }
  .topbar-inner { max-width: 46rem; margin: 0 auto; padding: .5rem 1rem; display: flex; flex-wrap: wrap; align-items: center; gap: .25rem 1.25rem; }
  .brand { font-weight: 700; color: var(--ink); text-decoration: none; }
  .nav { display: flex; flex-wrap: wrap; gap: .25rem; margin: 0; }
  .nav a { padding: .5rem .75rem; border-radius: .5rem; color: var(--muted); text-decoration: none; font-weight: 600; min-height: 2.75rem; display: inline-flex; align-items: center; }
  .nav a:hover { background: var(--surface-2); color: var(--ink); }
  .nav a[aria-current="page"] { color: var(--accent-ink); background: var(--accent); }
  .bar { background: var(--surface-2); border-bottom: 1px solid var(--line); font-size: .875rem; color: var(--muted); }
  .bar span { display: block; max-width: 46rem; margin: 0 auto; padding: .5rem 1rem; }

  .slot { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 1rem; margin: 1rem 0; }
  .slot-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; }
  .meta { margin: .25rem 0 .75rem; color: var(--muted); font-size: .875rem; }
  .state { display: inline-flex; align-items: center; gap: .4rem; padding: .125rem .625rem; border-radius: 999px; font-size: .8125rem; font-weight: 700; background: var(--done-bg); color: var(--done-ink); }
  .state::before { content: ""; width: .5rem; height: .5rem; border-radius: 50%; background: currentColor; }
  .state-awaiting_approval { background: var(--wait-bg); color: var(--wait-ink); }
  .state-approved, .state-published { background: var(--ok-bg); color: var(--ok-ink); }
  .state-planned, .state-drafting, .state-publishing { background: var(--live-bg); color: var(--live-ink); }
  .state-skipped, .state-failed, .state-missed { background: var(--bad-bg); color: var(--bad-ink); }
  .reason { margin: .75rem 0 0; padding: .625rem .75rem; border-radius: .5rem; background: var(--bad-bg); color: var(--bad-ink); font-size: .9375rem; }

  .slot-body { display: grid; gap: .75rem; margin-top: .25rem; }
  @media (min-width: 52rem) { .slot-body.has-card { grid-template-columns: minmax(0, 1fr) 17rem; align-items: start; } }
  .post { background: var(--surface-2); border: 1px solid var(--line); border-radius: .5rem; padding: .75rem .875rem; }
  .preview { white-space: pre-wrap; margin: 0; line-height: 1.5; overflow-wrap: anywhere; }
  .see-more { color: var(--link); font-weight: 600; white-space: nowrap; }
  .preview-folded { opacity: .7; }
  .hint { color: var(--muted); font-size: .8125rem; margin: .5rem 0 0; }
  .card-figure { margin: 0; }
  img.card { display: block; width: 100%; height: auto; border-radius: .5rem; border: 1px solid var(--line); }

  .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .875rem; align-items: center; }
  .actions form { margin: 0; }
  details.more { margin-top: .75rem; border-top: 1px solid var(--line); padding-top: .25rem; }
  details.more > summary { cursor: pointer; padding: .625rem 0; min-height: 2.75rem; color: var(--muted); font-weight: 600; }
  details.more[open] > summary { color: var(--ink); }
  .more-group { margin: .5rem 0 0; }
  .more-group > p { margin: 0 0 .25rem; font-size: .8125rem; color: var(--muted); font-weight: 600; }
  form.upload { display: grid; gap: .5rem; margin-top: .5rem; font-size: .9375rem; }
  form.upload label { margin: 0; font-weight: 600; font-size: .875rem; }

  button, .button { display: inline-flex; align-items: center; justify-content: center; min-height: 2.75rem; padding: .5rem 1.125rem; border: 1px solid transparent; border-radius: .5rem; background: var(--accent); color: var(--accent-ink); font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; transition: background-color .15s ease-out, border-color .15s ease-out; }
  button:hover, .button:hover { filter: brightness(1.08); }
  button:active, .button:active { filter: brightness(.95); }
  .secondary { background: transparent; color: var(--link); border-color: var(--line); }
  .secondary:hover { background: var(--surface-2); filter: none; }
  .danger { background: transparent; color: var(--bad-ink); border-color: var(--bad-ink); }
  .danger:hover { background: var(--bad-bg); filter: none; }

  .errors { color: var(--bad-ink); background: var(--bad-bg); border-radius: .5rem; padding: .75rem 1rem .75rem 2rem; }
  .saved { color: var(--ok-ink); background: var(--ok-bg); border-radius: .5rem; padding: .625rem .875rem; }
  label { display: block; margin: 1rem 0 .25rem; font-weight: 600; }
  input[type=text], input[type=file], textarea { width: 100%; font: inherit; color: var(--ink); background: var(--surface); border: 1px solid var(--line); border-radius: .5rem; padding: .625rem .75rem; }
  input[type=text] { min-height: 2.75rem; }
  textarea { min-height: 18rem; line-height: 1.5; }
  textarea.sample { min-height: 7rem; margin-bottom: .5rem; }
  .topic form { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
  .topic form input[type=text] { flex: 1 1 14rem; width: auto; }
  .login { max-width: 24rem; margin: 20vh auto 0; text-align: center; }
  .login .slot { padding: 1.5rem; }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style>
</head>
<body>
${current === undefined ? "" : '<a class="skip" href="#content">Skip to content</a>'}${topbar(current)}
${body}
</body>
</html>`;
}

export function loginPage(): string {
  return page(
    "Sign in",
    `<main id="content" class="login"><div class="slot"><h1>LinkedIn auto-post</h1><p class="meta">Drafts are written for you. Nothing is posted until you approve it.</p><p><a class="button" href="/auth/linkedin">Sign in with LinkedIn</a></p></div></main>`,
  );
}

function tokenStatus(daysLeft: number | null, rejected: boolean): string {
  if (rejected) return "LinkedIn rejected the token. Log in again.";
  if (daysLeft === null) return "Token: none stored. Log in again.";
  if (daysLeft === 0) return "Token expired. Log in again.";
  return `Token: ${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`;
}


const stateLabel = (state: string) => state.replace(/_/g, " ");

function slotCard(item: QueueItem): string {
  const kind = item.kind === "topic" ? "Topic post" : "hs.dhikr post";
  const topic = item.topic ? ` &middot; ${escapeHtml(item.topic)}` : "";
  let post = "";
  if (item.draftText) {
    const { visible, folded } = splitPreview(item.draftText);
    post =
      `<div class="post"><p class="preview"><span class="preview-visible">${escapeHtml(visible)}</span>` +
      (folded
        ? `<span class="see-more">&hellip;see more</span><span class="preview-folded">${escapeHtml(folded)}</span>`
        : "") +
      `</p><p class="hint">Preview is approximate: LinkedIn picks the exact cut-off by screen width.</p></div>`;
  }
  const post_ = (name: string, label: string, style = "secondary") =>
    `<form method="post" action="/dashboard/slots/${item.id}/${name}"><button type="submit" class="${style}">${label}</button></form>`;
  const hasDraft = EDITABLE_STATES.includes(item.state);
  const cardImg = item.cardContent
    ? `<figure class="card-figure"><img class="card" src="/dashboard/slots/${item.id}/card.png" alt="${escapeHtml(item.cardContent.altText)}" data-card-template="${item.cardContent.template}" width="600"><figcaption class="hint">Image description: ${escapeHtml(item.cardContent.altText)}</figcaption></figure>`
    : "";
  const cardForm = (label: string, template?: CardTemplate) =>
    `<form method="post" action="/dashboard/slots/${item.id}/card">${template ? `<input type="hidden" name="template" value="${template}">` : ""}<button type="submit" class="secondary">${label}</button></form>`;

  // What the weekly review needs is always in view; everything else waits behind "More".
  const primary = [
    item.state === "awaiting_approval" ? post_("approve", "Approve", "") : "",
    item.state === "approved" ? post_("unapprove", "Un-approve") : "",
    hasDraft ? `<a class="button secondary" href="/dashboard/slots/${item.id}/edit">Edit</a>` : "",
    !hasDraft && item.state === "planned" ? post_("skip", "Skip", "danger") : "",
  ].join("");

  const group = (title: string, content: string) => (content ? `<div class="more-group"><p>${title}</p><div class="actions">${content}</div></div>` : "");
  const more = hasDraft
    ? `<details class="more"><summary>More</summary>
${group("Rewrite", item.kind === "topic" ? post_("regenerate", "Regenerate") + post_("swap-topic", "Swap topic") : "")}
${group("Image card", cardForm(item.cardContent ? "New card" : "Make card") + CARD_TEMPLATES.filter((t) => t !== item.cardContent?.template).map((t) => cardForm(`Card: ${t}`, t)).join(""))}
<div class="more-group"><p>Use your own image</p><form class="upload" method="post" action="/dashboard/slots/${item.id}/upload" enctype="multipart/form-data"><label>PNG or JPEG, up to 5 MB <input type="file" name="image" accept="image/png,image/jpeg" required></label><label>Alt text (required) <input type="text" name="altText" maxlength="300" required placeholder="Describe the image"></label><div class="actions"><button type="submit" class="secondary">Use this image</button></div></form></div>
${group("Not this week", post_("skip", "Skip", "danger"))}
</details>`
    : "";

  const link = item.linkedinPostId
    ? `<p><a href="${escapeHtml(linkedinPostUrl(item.linkedinPostId))}">View on LinkedIn</a></p>`
    : "";
  const reason = item.skipReason ? `<p class="reason">${escapeHtml(item.skipReason)}</p>` : "";
  return `<article class="slot" data-slot="${item.id}">
<div class="slot-head"><h2>${escapeHtml(formatCairoSlot(item.scheduledAt))}</h2><span class="state state-${item.state}">${escapeHtml(stateLabel(item.state))}</span></div>
<p class="meta">${kind}${topic}</p>
<div class="slot-body${cardImg ? " has-card" : ""}">${post}${cardImg}</div>
${reason}${link}${primary ? `<div class="actions">${primary}</div>` : ""}
${more}
</article>`;
}

export function dashboardPage(opts: {
  ownerName: string;
  tokenDaysLeft: number | null;
  tokenRejected: boolean;
  queue: QueueItem[];
}): string {
  return page(
    "Dashboard",
    `<div class="bar" role="status"><span>${tokenStatus(opts.tokenDaysLeft, opts.tokenRejected)}</span></div>
<main id="content">
<h1>Queue</h1>
<p>Signed in as ${escapeHtml(opts.ownerName)}. Times are Cairo time.</p>
${opts.queue.length ? opts.queue.map(slotCard).join("\n") : "<p>No slots yet. They appear after the first scheduler tick.</p>"}
<form method="post" action="/logout"><button type="submit" class="secondary">Log out</button></form>
</main>`,
    "queue",
  );
}

export function historyPage(opts: { posts: PublishedPost[] }): string {
  const items = opts.posts
    .map((post) => {
      const when = post.publishedAt ? formatCairoSlot(post.publishedAt) : "";
      const url = post.linkedinPostId ? linkedinPostUrl(post.linkedinPostId) : "";
      return `<article class="slot" data-post="${post.id}">
<h2>${escapeHtml(when)}</h2>
<p class="meta">${escapeHtml(post.topic ?? "")}</p>
<p class="preview">${escapeHtml(post.draftText ?? "")}</p>
${url ? `<p><a href="${escapeHtml(url)}">View on LinkedIn</a></p>` : ""}
</article>`;
    })
    .join("\n");
  return page(
    "History",
    `<main id="content">
<h1>Published</h1>
${items || "<p>Nothing published yet.</p>"}
</main>`,
    "history",
  );
}

export function editPage(opts: { id: number; scheduledAt: Date; text: string; errors: string[] }): string {
  const errors = opts.errors.length
    ? `<ul class="errors">${opts.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul><p>Nothing was saved.</p>`
    : "";
  return page(
    "Edit draft",
    `<main id="content">
<h1>Edit draft</h1>
<p class="meta">${escapeHtml(formatCairoSlot(opts.scheduledAt))}. Your text is checked against the format rules (length, hashtags, banned phrases, no links); the AI never rewrites it. Saving it sends the post back to awaiting approval.</p>
${errors}
<form method="post" action="/dashboard/slots/${opts.id}/edit">
<textarea name="text" required>${escapeHtml(opts.text)}</textarea>
<div class="actions"><button type="submit">Save</button><a class="button secondary" href="/dashboard">Cancel</a></div>
</form>
</main>`,
    "queue",
  );
}

export function messagePage(title: string, lines: string[]): string {
  return page(title, `<main id="content">\n<h1>${escapeHtml(title)}</h1>\n${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("\n")}\n</main>`, "queue");
}

export function settingsPage(opts: { profile: DraftingProfile; errors: string[]; saved: boolean }): string {
  const { profile } = opts;
  const boxes = Array.from({ length: MAX_SAMPLES }, (_, i) =>
    `<textarea class="sample" name="samples" aria-label="Writing sample ${i + 1}">${escapeHtml(profile.writingSamples[i] ?? "")}</textarea>`,
  ).join("\n");
  const errors = opts.errors.length
    ? `<ul class="errors">${opts.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul><p>Nothing was saved.</p>`
    : "";
  return page(
    "Settings",
    `<main id="content">
<h1>Settings</h1>
${opts.saved ? '<p class="saved" role="status">Saved. New drafts will use these settings.</p>' : ""}
${errors}
<form method="post" action="/dashboard/settings">
<label for="role">Target role</label>
<input type="text" id="role" name="role" value="${escapeHtml(profile.role)}" required>
<label for="location">Location</label>
<input type="text" id="location" name="location" value="${escapeHtml(profile.location)}" required>
<label for="keywords">Keywords recruiters search for (separated by commas)</label>
<input type="text" id="keywords" name="keywords" value="${escapeHtml(profile.keywords.join(", "))}" required>
<h2>Writing samples</h2>
<p class="meta">${MIN_SAMPLES} to ${MAX_SAMPLES} posts you wrote yourself, so drafts sound like you. Leave extra boxes empty.</p>
${boxes}
<div class="actions"><button type="submit">Save</button></div>
</form>
</main>`,
    "settings",
  );
}

const TOPIC_LABEL: Record<TopicRow["status"], string> = {
  unused: "unused",
  "in-use": "given to a post",
  used: "published",
  off: "turned off",
};

export function topicsPage(opts: { topics: TopicRow[] }): string {
  const unused = opts.topics.filter((t) => t.status === "unused").length;
  const rows = opts.topics
    .map((t) => {
      const post = (name: string, label: string, style = "secondary") =>
        `<form method="post" action="/dashboard/topics/${t.id}/${name}"><button type="submit" class="${style}">${label}</button></form>`;
      const edit =
        t.status === "used"
          ? ""
          : `<form method="post" action="/dashboard/topics/${t.id}/edit"><input type="text" name="text" value="${escapeHtml(t.text)}" aria-label="Topic text" required><button type="submit" class="secondary">Save</button></form>`;
      return `<article class="topic slot" data-topic="${t.id}" data-status="${t.status}">
<p class="meta"><span class="state">${escapeHtml(TOPIC_LABEL[t.status])}</span></p>
${t.status === "used" ? `<p>${escapeHtml(t.text)}</p>` : edit}
<div class="actions">${t.status === "used" ? "" : post("toggle", t.status === "off" ? "Turn on" : "Turn off") + post("delete", "Delete", "danger")}</div>
</article>`;
    })
    .join("\n");
  return page(
    "Topics",
    `<main id="content">
<h1>Topics</h1>
<p class="meta">${unused} unused. Posts are drafted from unused topics only; you get a Telegram alert when fewer than ${LOW_TOPIC_THRESHOLD} remain.</p>
<form method="post" action="/dashboard/topics">
<label for="new-topic">Add a topic</label>
<input type="text" id="new-topic" name="text" required>
<div class="actions"><button type="submit">Add</button></div>
</form>
${rows}
</main>`,
    "topics",
  );
}
