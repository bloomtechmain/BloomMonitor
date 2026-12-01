import nodemailer from "nodemailer";
import { errorMessage } from "./aws";
import { loadConfig } from "./config";

export interface Notification {
  title: string;
  severity: "info" | "warning" | "critical" | "resolved";
  lines: string[];
}

async function post(url: string, body: unknown) {
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) throw new Error(`${resp.status} ${await resp.text()}`);
}

/** Sends to every configured channel. A failing channel is logged and does not block the others. */
export async function notify(n: Notification): Promise<void> {
  const cfg = loadConfig().notifications;
  const heading = `[${n.severity.toUpperCase()}] ${n.title}`;
  const text = [heading, ...n.lines].join("\n");
  const jobs: Promise<unknown>[] = [];

  if (cfg.slack_webhook_url) jobs.push(post(cfg.slack_webhook_url, { text }));
  if (cfg.teams_webhook_url) jobs.push(post(cfg.teams_webhook_url, { text: text.replaceAll("\n", "<br>") }));
  if (cfg.telegram?.bot_token && cfg.telegram.chat_id) {
    jobs.push(
      post(`https://api.telegram.org/bot${cfg.telegram.bot_token}/sendMessage`, {
        chat_id: cfg.telegram.chat_id,
        text,
      }),
    );
  }
  const email = cfg.email;
  if (email?.smtp_host && email.to?.length) {
    const transport = nodemailer.createTransport({
      host: email.smtp_host,
      port: email.smtp_port ?? 587,
      secure: email.smtp_port === 465,
      auth: email.username ? { user: email.username, pass: email.password } : undefined,
    });
    jobs.push(
      transport.sendMail({
        from: email.from || email.username,
        to: email.to.join(","),
        subject: `BloomMonitor: ${heading}`,
        text: n.lines.join("\n"),
      }),
    );
  }

  const results = await Promise.allSettled(jobs);
  for (const r of results) {
    if (r.status === "rejected") console.error("[BloomMonitor] notification failed:", errorMessage(r.reason));
  }
}
