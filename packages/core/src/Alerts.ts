import type { AlertEvent } from "./types.js";

type AlertLogger = {
  error: (object: unknown, message?: string) => void;
};

export async function sendAsyncAlert(
  webhookUrl: string | undefined,
  event: AlertEvent,
  logger?: AlertLogger
): Promise<void> {
  if (!webhookUrl) {
    return;
  }

  queueMicrotask(async () => {
    try {
      await fetch(webhookUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json"
        },
        body: JSON.stringify({
          text: `[Toolflow] ASYNC_ALERT ${event.toolName} (${event.traceId})`,
          event
        })
      });
    } catch (error) {
      logger?.error({ err: error, traceId: event.traceId }, "Failed to deliver webhook alert");
    }
  });
}
