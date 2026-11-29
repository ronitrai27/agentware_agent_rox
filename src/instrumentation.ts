// Runs once when the Next.js server starts, before the first request: compiles Rox's graph,
// checks and warms what it needs, and prints the result.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { startRox } = await import("./lib/startup");
    await startRox();
  } catch (error) {
    console.error(
      `Rox could not start: ${error instanceof Error ? error.message : error}`,
    );
  }
  // Telegram: messages to the bot from a linked chat are answered by Rox; merge approval buttons.
  try {
    const { startTelegramPoller } = await import("./lib/telegram-poller");
    startTelegramPoller();
  } catch (error) {
    console.error(
      `Telegram polling could not start: ${error instanceof Error ? error.message : error}`,
    );
  }
  // Slack Socket Mode: @rox mentions, DMs and merge buttons over a websocket (no public URL).
  try {
    const { startSlackSocket } = await import("./lib/slack-socket");
    startSlackSocket();
  } catch (error) {
    console.error(
      `Slack Socket Mode could not start: ${error instanceof Error ? error.message : error}`,
    );
  }
  // Better Stack incidents, once a minute (its free plan cannot send webhooks). No model involved.
  try {
    const { startBetterStackPoller } = await import("./lib/betterstack-poller");
    startBetterStackPoller();
  } catch (error) {
    console.error(
      `Better Stack polling could not start: ${error instanceof Error ? error.message : error}`,
    );
  }
}
