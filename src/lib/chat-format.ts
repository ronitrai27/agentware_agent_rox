// Rox answers in Markdown. Slack wants mrkdwn and Telegram wants HTML; these turn one into the
// other. Only http(s) links become links; tables become monospace blocks, which both read well.

const escapeHtml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Markdown tables, as their own monospace block. */
function fenceTables(md: string): string {
  const out: string[] = [];
  let table: string[] = [];
  const flush = () => {
    if (table.length) out.push("```", ...table, "```");
    table = [];
  };
  for (const line of md.split("\n")) {
    if (/^\s*\|.*\|\s*$/.test(line)) {
      // The |---|---| separator row adds nothing in monospace.
      if (!/^\s*\|[\s:|-]+\|\s*$/.test(line)) table.push(line.trim());
    } else {
      flush();
      out.push(line);
    }
  }
  flush();
  return out.join("\n");
}

/** Slack mrkdwn. */
export function toSlack(md: string): string {
  return fenceTables(md)
    .split(/(```[\s\S]*?```)/g)
    .map((part) =>
      part.startsWith("```")
        ? escapeHtml(part)
        : escapeHtml(part)
            .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
            .replace(/\*\*(.+?)\*\*/g, "*$1*")
            .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "<$2|$1>")
            .replace(/^(\s*)[-*]\s+/gm, "$1• "),
    )
    .join("")
    .slice(0, 3_800);
}

/** Telegram HTML (parse_mode HTML). */
export function toTelegramHtml(md: string): string {
  return fenceTables(md)
    .split(/(```[\s\S]*?```)/g)
    .map((part) =>
      part.startsWith("```")
        ? `<pre>${escapeHtml(part.replace(/^```\w*\n?|```$/g, ""))}</pre>`
        : escapeHtml(part)
            .replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>")
            .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
            .replace(/`([^`\n]+)`/g, "<code>$1</code>")
            .replace(
              /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
              (_m, text: string, url: string) =>
                `<a href="${url.replaceAll('"', "%22")}">${text}</a>`,
            )
            .replace(/^(\s*)[-*]\s+/gm, "$1• "),
    )
    .join("")
    .slice(0, 3_900);
}
