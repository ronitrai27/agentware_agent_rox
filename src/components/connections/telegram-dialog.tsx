"use client";

import {
  CheckCircle2Icon,
  ExternalLinkIcon,
  Loader2Icon,
  XIcon,
} from "lucide-react";
import Image from "next/image";
import { useEffect, useState, useTransition } from "react";
import {
  checkTelegramConnection,
  connectTelegram,
  disconnectReport,
} from "@/app/(app)/home/actions";
import type { ReportConnection, TelegramCheck } from "@/lib/report-connections";

/** What Rox really does in Telegram today. Shown in the dialog. */
const TELEGRAM_CAPABILITIES = [
  "Sends a report after every run, when Telegram is chosen in Settings.",
  "Says why when it stops without a fix.",
  "Writes only to the chat you link here.",
];

export function TelegramDialog({
  connection,
  onClose,
}: {
  connection: ReportConnection | null;
  onClose: () => void;
}) {
  const [check, setCheck] = useState<TelegramCheck | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, startCheck] = useTransition();
  const [saving, startSave] = useTransition();

  // Check the bot token and get this user's Start link as soon as the dialog opens.
  useEffect(
    () =>
      startCheck(async () => {
        const r = await checkTelegramConnection();
        if (!r.ok) return setError(r.error);
        setCheck(r.check);
        setLink(r.link);
      }),
    [],
  );

  const confirm = () =>
    startSave(async () => {
      setError(null);
      const r = await connectTelegram();
      if (!r.ok) return setError(r.error);
      onClose();
    });

  const disconnect = () =>
    startSave(async () => {
      const r = await disconnectReport("telegram");
      if (!r.ok) return setError(r.error);
      onClose();
    });

  return (
    <div className="fixed inset-0 z-50 grid place-items-center p-4">
      <button
        type="button"
        aria-label="Close dialog"
        onClick={onClose}
        className="absolute inset-0 bg-ink/35"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="telegram-dialog-title"
        className="relative z-10 w-full max-w-md rounded-xl border border-ink/25 bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="grid size-10 place-items-center overflow-hidden rounded border border-ink/20 bg-white">
              <Image
                src="/telegram.jpeg"
                alt=""
                width={44}
                height={44}
                unoptimized
                className="size-full object-cover"
              />
            </span>
            <div>
              <h3
                id="telegram-dialog-title"
                className="font-rox text-[17px] font-semibold text-ink"
              >
                {connection ? "Telegram is connected" : "Connect Telegram"}
              </h3>
              <p className="text-[12px] text-ink-muted">
                {connection
                  ? `${connection.channelName ?? connection.channelId}${connection.botUser ? ` · @${connection.botUser}` : ""}`
                  : "Uses the Rox bot token saved on the server"}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="focusable grid size-7 place-items-center rounded-md text-ink/60 hover:bg-ink/8 hover:text-ink"
          >
            <XIcon aria-hidden="true" className="size-4" />
          </button>
        </div>

        <div className="mt-4 rounded-lg border border-ink/20 bg-paper p-3.5">
          <p className="text-[11.5px] font-semibold uppercase tracking-wider text-ink-muted">
            What Rox does in Telegram
          </p>
          <ul className="mt-2 space-y-1.5 text-[13px] text-ink">
            {TELEGRAM_CAPABILITIES.map((c) => (
              <li key={c} className="flex gap-2">
                <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[#2f7d4f]" />
                {c}
              </li>
            ))}
          </ul>
        </div>

        <div className="mt-4 text-[13px]">
          {checking && !check && (
            <p className="flex items-center gap-2 text-ink-soft">
              <Loader2Icon className="size-4 animate-spin" />
              Checking the Telegram bot…
            </p>
          )}
          {check?.ready && (
            <p className="flex items-center gap-2">
              <CheckCircle2Icon className="size-3.5 text-[#2f7d4f]" />
              <span className="text-ink">
                Bot ready: <b>@{check.botUser}</b>
              </span>
            </p>
          )}
          {check?.ready && link && !connection && (
            <ol className="mt-3 space-y-2 text-ink">
              <li>
                <span className="font-semibold">1.</span> Open the bot and press{" "}
                <b>Start</b>. For a group, open the link and add the bot to the
                group.
                <a
                  href={link}
                  target="_blank"
                  rel="noreferrer"
                  className="focusable mt-1.5 flex w-fit items-center gap-1.5 rounded-md border border-ink/25 bg-white px-2.5 py-1.5 text-[12.5px] font-medium text-ink hover:bg-paper"
                >
                  <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
                  Open @{check.botUser} in Telegram
                </a>
              </li>
              <li>
                <span className="font-semibold">2.</span> Come back and press{" "}
                <b>I pressed Start</b>. Rox finds your chat and says hello
                there.
              </li>
            </ol>
          )}
          {(error ?? check?.error) && (
            <p className="mt-3 rounded-md border border-red-700/25 bg-red-50 px-3 py-2 text-[12.5px] text-red-800">
              {error ?? check?.error}
            </p>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          {connection ? (
            <button
              type="button"
              onClick={disconnect}
              disabled={saving}
              className="focusable h-8 rounded-md border border-red-700/30 bg-white px-3 text-[12.5px] font-medium text-red-800 hover:bg-red-50 disabled:opacity-60"
            >
              Disconnect
            </button>
          ) : (
            <button
              type="button"
              onClick={confirm}
              disabled={saving || !check?.ready}
              className="focusable inline-flex h-8 items-center gap-1.5 rounded-md bg-ink px-3 text-[12.5px] font-medium text-white hover:bg-ink/90 disabled:opacity-60"
            >
              {saving && <Loader2Icon className="size-3.5 animate-spin" />}I
              pressed Start
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
