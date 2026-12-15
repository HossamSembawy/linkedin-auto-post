import type { TelegramPort } from "./notifier";

export interface TelegramOptions {
  botToken: string;
  /** The owner's chat. Nothing is ever sent anywhere else. */
  chatId: string;
  /** Override for tests; defaults to the real Bot API. */
  apiBaseUrl?: string;
}

/** Sends plain-text messages to the owner's chat through the Telegram Bot API. */
export function createTelegram(options: TelegramOptions): TelegramPort {
  const base = options.apiBaseUrl ?? "https://api.telegram.org";
  return {
    async sendMessage(text) {
      let res: Response;
      try {
        res = await fetch(`${base}/bot${options.botToken}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: options.chatId, text }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        // The URL contains the bot token, so never pass the underlying error on.
        throw new Error("Telegram request failed");
      }
      if (!res.ok) throw new Error(`Telegram rejected the message (HTTP ${res.status})`);
    },
  };
}
