import { formatCairoSlot } from "./cairo-time";
import { linkedinPostUrl } from "./linkedin";
import { splitPreview } from "./preview";
import { CARD_TEMPLATES, type CardTemplate } from "./card";
import { LOW_TOPIC_THRESHOLD, type TopicRow } from "./topics";
import { MAX_SAMPLES, MIN_SAMPLES, type DraftingProfile } from "./settings";
import { EDITABLE_STATES, type PublishedPost, type QueueItem } from "./slots";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; color: #1b1f23; background: #f3f2ef; }
  main { max-width: 40rem; margin: 0 auto; padding: 1rem; }
  .bar { display: flex; flex-wrap: wrap; gap: .5rem 1.5rem; padding: .75rem 1rem; background: #fff; border-bottom: 1px solid #d0d7de; }
  .slot { background: #fff; border: 1px solid #d0d7de; border-radius: .5rem; padding: 1rem; margin: 1rem 0; }
  .slot h2 { margin: 0 0 .25rem; font-size: 1.1rem; }
  .meta { margin: 0 0 .75rem; color: #57606a; font-size: .9rem; }
  .state { font-weight: 600; }
  .state-skipped, .state-failed, .state-missed { color: #b42318; }
  .reason { color: #b42318; margin: .5rem 0 0; }
  .preview { white-space: pre-wrap; margin: 0; line-height: 1.4; }
  .see-more { color: #0a66c2; font-weight: 600; }
  .preview-folded { opacity: .55; }
  .hint { color: #57606a; font-size: .8rem; margin: .5rem 0 0; }
  img.card { display: block; max-width: 100%; height: auto; border-radius: .5rem; margin-top: .75rem; }
  .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .75rem; }
  .actions form { margin: 0; }
  form.upload { margin-top: .75rem; display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; font-size: .9rem; }
  form.upload input[type=text] { min-width: 14rem; }
  .secondary { background: #fff; color: #0a66c2; border: 1px solid #0a66c2; }
  .errors { color: #b42318; }
  textarea.sample { min-height: 7rem; }
  input[type=text] { width: 100%; box-sizing: border-box; font: inherit; padding: .5rem; }
  label { display: block; margin: 1rem 0 .25rem; font-weight: 600; }
  .saved { color: #1a7f37; }
  textarea { width: 100%; min-height: 18rem; box-sizing: border-box; font: inherit; line-height: 1.4; padding: .5rem; }
  .button, button { display: inline-block; padding: .75rem 1.25rem; border: 0; border-radius: .5rem; background: #0a66c2; color: #fff; font-size: 1rem; text-decoration: none; cursor: pointer; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

export function loginPage(): string {
  return page(
    "Sign in",
    `<main><h1>LinkedIn auto-post</h1><p><a class="button" href="/auth/linkedin">Sign in with LinkedIn</a></p></main>`,
  );
}

function tokenStatus(daysLeft: number | null, rejected: boolean): string {
  if (rejected) return "LinkedIn rejected the token. Log in again.";
  if (daysLeft === null) return "Token: none stored. Log in again.";
  if (daysLeft === 0) return "Token expired. Log in again.";
  return `Token: ${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`;
}

const nav = `<p class="nav"><a href="/dashboard">Queue</a> &middot; <a href="/dashboard/history">History</a> &middot; <a href="/dashboard/topics">Topics</a> &middot; <a href="/dashboard/settings">Settings</a></p>`;

const stateLabel = (state: string) => state.replace(/_/g, " ");

function slotCard(item: QueueItem): string {
  const kind = item.kind === "topic" ? "Topic post" : "hs.dhikr post";
  const topic = item.topic ? ` &middot; ${escapeHtml(item.topic)}` : "";
  let body = "";
  if (item.draftText) {
    const { visible, folded } = splitPreview(item.draftText);
    body =
      `<p class="preview"><span class="preview-visible">${escapeHtml(visible)}</span>` +
      (folded
        ? `<span class="see-more">&hellip;see more</span><span class="preview-folded">${escapeHtml(folded)}</span>`
        : "") +
      `</p><p class="hint">Preview is approximate: LinkedIn picks the exact cut-off by screen width.</p>`;
  }
  const approve =
    item.state === "awaiting_approval"
      ? `<form method="post" action="/dashboard/slots/${item.id}/approve"><button type="submit">Approve</button></form>`
      : "";
  const action = (name: string, label: string) =>
    `<form method="post" action="/dashboard/slots/${item.id}/${name}"><button type="submit" class="secondary">${label}</button></form>`;
  const hasDraft = EDITABLE_STATES.includes(item.state);
  const cardImg = item.cardContent
    ? `<img class="card" src="/dashboard/slots/${item.id}/card.png" alt="${escapeHtml(item.cardContent.altText)}" data-card-template="${item.cardContent.template}" width="600">`
    : "";
  const cardForm = (label: string, template?: CardTemplate) =>
    `<form method="post" action="/dashboard/slots/${item.id}/card">${template ? `<input type="hidden" name="template" value="${template}">` : ""}<button type="submit" class="secondary">${label}</button></form>`;
  const cardActions = hasDraft
    ? cardForm(item.cardContent ? "New card" : "Make card") +
      CARD_TEMPLATES.filter((t) => t !== item.cardContent?.template).map((t) => cardForm(`Card: ${t}`, t)).join("")
    : "";
  const uploadForm = hasDraft
    ? `<form class="upload" method="post" action="/dashboard/slots/${item.id}/upload" enctype="multipart/form-data"><label>Your own image (PNG or JPEG, up to 5 MB) <input type="file" name="image" accept="image/png,image/jpeg" required></label> <label>Alt text <input type="text" name="altText" maxlength="300" required placeholder="Describe the image"></label> <button type="submit" class="secondary">Use this image</button></form>`
    : "";
  const actions = [
    cardActions,
    item.state === "approved" ? action("unapprove", "Un-approve") : "",
    hasDraft ? `<a class="button secondary" href="/dashboard/slots/${item.id}/edit">Edit</a>` : "",
    hasDraft && item.kind === "topic" ? action("regenerate", "Regenerate") : "",
    hasDraft && item.kind === "topic" ? action("swap-topic", "Swap topic") : "",
    hasDraft || item.state === "planned" ? action("skip", "Skip") : "",
  ].join("");
  const link = item.linkedinPostId
    ? `<p><a href="${escapeHtml(linkedinPostUrl(item.linkedinPostId))}">View on LinkedIn</a></p>`
    : "";
  const reason = item.skipReason ? `<p class="reason">${escapeHtml(item.skipReason)}</p>` : "";
  return `<article class="slot" data-slot="${item.id}">
<h2>${escapeHtml(formatCairoSlot(item.scheduledAt))}</h2>
<p class="meta">${kind}${topic} &middot; <span class="state state-${item.state}">${escapeHtml(stateLabel(item.state))}</span></p>
${body}${cardImg}${reason}${link}<div class="actions">${approve}${actions}</div>${uploadForm}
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
<main>
${nav}
<h1>Queue</h1>
<p>Signed in as ${escapeHtml(opts.ownerName)}. Times are Cairo time.</p>
${opts.queue.length ? opts.queue.map(slotCard).join("\n") : "<p>No slots yet. They appear after the first scheduler tick.</p>"}
<form method="post" action="/logout"><button type="submit">Log out</button></form>
</main>`,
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
    `<main>
${nav}
<h1>Published</h1>
${items || "<p>Nothing published yet.</p>"}
</main>`,
  );
}

export function editPage(opts: { id: number; scheduledAt: Date; text: string; errors: string[] }): string {
  const errors = opts.errors.length
    ? `<ul class="errors">${opts.errors.map((e) => `<li>${escapeHtml(e)}</li>`).join("")}</ul><p>Nothing was saved.</p>`
    : "";
  return page(
    "Edit draft",
    `<main>
${nav}
<h1>Edit draft</h1>
<p class="meta">${escapeHtml(formatCairoSlot(opts.scheduledAt))}. Your text is checked against the format rules (length, hashtags, banned phrases, no links); the AI never rewrites it. Saving it sends the post back to awaiting approval.</p>
${errors}
<form method="post" action="/dashboard/slots/${opts.id}/edit">
<textarea name="text" required>${escapeHtml(opts.text)}</textarea>
<div class="actions"><button type="submit">Save</button><a class="button secondary" href="/dashboard">Cancel</a></div>
</form>
</main>`,
  );
}

export function messagePage(title: string, lines: string[]): string {
  return page(title, `<main>\n${nav}\n<h1>${escapeHtml(title)}</h1>\n${lines.map((l) => `<p>${escapeHtml(l)}</p>`).join("\n")}\n</main>`);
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
    `<main>
${nav}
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
      const post = (name: string, label: string) =>
        `<form method="post" action="/dashboard/topics/${t.id}/${name}"><button type="submit" class="secondary">${label}</button></form>`;
      const edit =
        t.status === "used"
          ? ""
          : `<form method="post" action="/dashboard/topics/${t.id}/edit"><input type="text" name="text" value="${escapeHtml(t.text)}" aria-label="Topic text" required><button type="submit" class="secondary">Save</button></form>`;
      return `<article class="topic slot" data-topic="${t.id}" data-status="${t.status}">
<p class="meta"><span class="state">${escapeHtml(TOPIC_LABEL[t.status])}</span></p>
${t.status === "used" ? `<p>${escapeHtml(t.text)}</p>` : edit}
<div class="actions">${t.status === "used" ? "" : post("toggle", t.status === "off" ? "Turn on" : "Turn off") + post("delete", "Delete")}</div>
</article>`;
    })
    .join("\n");
  return page(
    "Topics",
    `<main>
${nav}
<h1>Topics</h1>
<p class="meta">${unused} unused. Posts are drafted from unused topics only; you get a Telegram alert when fewer than ${LOW_TOPIC_THRESHOLD} remain.</p>
<form method="post" action="/dashboard/topics">
<label for="new-topic">Add a topic</label>
<input type="text" id="new-topic" name="text" required>
<div class="actions"><button type="submit">Add</button></div>
</form>
${rows}
</main>`,
  );
}
