# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
One person: the owner, a fresh software engineering graduate in Cairo job-hunting for junior backend roles. They open the dashboard about once a week (often on their phone, sometimes on a desktop) to review the week's drafted LinkedIn posts. The job is a review of about two minutes: read each draft the way LinkedIn will show it, then approve, edit or skip. Phone and desktop matter equally.

## Product Purpose
An approve-then-post LinkedIn scheduler. It drafts three posts a week with Claude (two topic posts and one about the owner's hs.dhikr app), checks them, and publishes only what the owner approved, at 09:00 Cairo time. Every post is human-approved because LinkedIn's API terms forbid fully automated posting. Success: the weekly review takes minutes, and nothing wrong ever goes out under the owner's name.

## Positioning
A private, single-owner tool that is also a public portfolio project: recruiters may read the repository and see the dashboard in screenshots or the demo, so it should look like careful engineering.

## Operating Context
Private dashboard behind LinkedIn sign-in (only the owner's account is allowed). Pages: Queue (preview, edit, regenerate, swap topic, card options, image upload, approve, un-approve, skip), History, Topics, Settings, Edit, Login. Server-rendered HTML with one inline stylesheet in `src/views.ts` and no client-side JavaScript. `npm run demo` runs the real app with pretend services for looking around.

## Capabilities and Constraints
- Slot states: planned, drafting, awaiting approval, approved, publishing, published, skipped, missed, failed. A skipped, missed or failed slot shows a reason.
- A post preview shows LinkedIn's "see more" cut-off; the preview is approximate.
- Each post can have an image card (generated or uploaded) with required alt text.
- No client-side JavaScript framework; actions are plain form posts, and any disclosure (such as a More section) must work without JavaScript.
- Free-tier hosting; no external fonts or assets that need a paid service.

## Brand Commitments
Name: linkedin-auto-post. No existing logo or brand assets. The user wants the UI "fixed up", with a clear primary action per slot.

## Evidence on Hand
No user research. The dashboard has been seen only in tests and the demo (`npm run demo`). Do not fabricate testimonials or usage data.

## Product Principles
- The weekly review is the whole product: one clear primary action per slot, everything else out of the way.
- Make it hard to approve the wrong thing: show exactly what will be posted, including the image and its alt text.
- State is always legible at a glance: what is waiting, what is done, what went wrong and why.
- A phone and a desktop get the same quality of experience.
- Plain and reliable over clever: it must work without JavaScript.

## Accessibility & Inclusion
Alt text is required on every image. No other standard has been stated; treat WCAG AA contrast and keyboard operation as the baseline.
