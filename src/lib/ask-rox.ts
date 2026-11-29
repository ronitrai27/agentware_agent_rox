// Sends a question to Rox from anywhere on the page (the run sheet's "Explain this run").
// An open chat takes it; on Home with no chat open, it starts a new chat; anywhere else the
// question waits in sessionStorage and Home picks it up after navigating there.

export const ASK_ROX = "rox:ask";
const PENDING = "rox:ask-pending";

export type AskDetail = { text: string; handled: boolean };

export function askRox(text: string) {
  const detail: AskDetail = { text, handled: false };
  window.dispatchEvent(new CustomEvent<AskDetail>(ASK_ROX, { detail }));
  if (detail.handled) return;
  window.sessionStorage.setItem(PENDING, text);
  window.location.assign("/home");
}

/** The question waiting from another page, taken once. */
export function takePendingAsk(): string | null {
  const text = window.sessionStorage.getItem(PENDING);
  if (text) window.sessionStorage.removeItem(PENDING);
  return text;
}

export function explainRunPrompt(runId: string, title: string | null): string {
  return `Explain run ${runId}${title ? ` ("${title}")` : ""} in depth: what triggered it, the root cause with the exact files and lines, what Rox changed, every check and security finding (Semgrep rule, file, line), the judge's verdict, how it ended, and what I should do next.`;
}
