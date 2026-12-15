/** LinkedIn collapses a post after roughly three lines or ~210 characters, whichever comes first. */
const MAX_CHARS = 210;
const MAX_LINES = 3;

export interface PostPreview {
  /** What shows in the feed before "see more". */
  visible: string;
  /** What only appears after "see more"; empty when the whole post fits. */
  folded: string;
}

/** An approximation: LinkedIn decides the exact cut by screen width. */
export function splitPreview(text: string): PostPreview {
  const lines = text.split("\n");
  const lineCut = lines.length > MAX_LINES ? lines.slice(0, MAX_LINES).join("\n").length : text.length;

  let cut = lineCut;
  if (text.length > MAX_CHARS && MAX_CHARS < cut) {
    const lastSpace = text.lastIndexOf(" ", MAX_CHARS);
    cut = lastSpace > 0 ? lastSpace : MAX_CHARS;
  }

  if (cut >= text.length) return { visible: text, folded: "" };
  const visible = text.slice(0, cut).trimEnd();
  return { visible, folded: text.slice(visible.length) };
}
