// Text that came from an attacker can hide itself: bidi controls reorder what a reader sees,
// zero-width and tag characters are invisible, blank look-alikes pass for spaces, and a newline lets
// one value pose as several lines (a forged "decision APPROVED" row). Everything shown from an event
// field goes through `safe`, so a reader sees an escape instead.

const HIDDEN = /[\u00ad\u034f\u061c\u115f\u1160\u180b-\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff9-\ufffb]|[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]|\udb40[\udc00-\udc7f\udd00-\uddef]/g;

function escapeOne(match: string): string {
  const cp = match.codePointAt(0) ?? 0;
  return cp > 0xffff ? `\\U${cp.toString(16).padStart(8, "0")}` : `\\u${cp.toString(16).padStart(4, "0")}`;
}

/** Hidden characters become visible escapes; CR/LF/tab become a visible mark; the result is one line. */
export function safe(text: string): string {
  return text.replace(/\r\n|\r|\n|\t/g, " ⏎ ").replace(HIDDEN, escapeOne);
}

/** Like `safe`, but keeps line breaks (for fields the UI itself builds from several parts). */
export function safeKeepLines(text: string): string {
  return text.split("\n").map((line) => line.replace(/\r|\t/g, " ").replace(HIDDEN, escapeOne)).join("\n");
}
