"use client";

import { useId, useRef, useState } from "react";
import type { ResumeFile } from "./AboutScreen";
import { Icon } from "./AdminFrame";
import { changeSettled } from "./liveCount";
import { Button, SheetHead } from "./parts";
import { pageSaves } from "./saveStore";

export type ResumeAnswer = { ok: true; files: ResumeFile[] } | { ok: false; reason: string };

const SAVE_KEY = "about-resume";
const LOST = "Could not reach the dashboard. Check that it is running, then try again.";
const UNREAD = "The dashboard gave an answer that could not be read. Reload the page.";

const pages = (count: number | null) =>
  count === null ? "" : `${count} ${count === 1 ? "page" : "pages"}`;
const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const UNCHECKED = "This file did not pass the upload check. Remove it and upload it again.";

function FileLinks({ fileUrl, file }: { fileUrl: string; file: ResumeFile }) {
  const href = `${fileUrl}/${file.id}`;
  return (
    <>
      <a className="adm-btn" data-kind="ghost" href={href} target="_blank" rel="noopener">
        Open<span className="adm-hidden"> {file.filename}</span>
      </a>
      <a className="adm-btn" data-kind="ghost" href={href} download>
        Download<span className="adm-hidden"> {file.filename}</span>
      </a>
    </>
  );
}

/**
 * The résumé card: the file visitors can download, a replacement for it, and the files kept from
 * before. A new file is checked and cleaned by the server, then used at once.
 */
export function AboutResume({
  files: first,
  off,
  url,
  fileUrl,
  target,
}: {
  files: ResumeFile[];
  off: boolean;
  url: string;
  fileUrl: string;
  target: string;
}) {
  const [files, setFiles] = useState(first);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");
  const [refused, setRefused] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const pickerId = useId();
  const active = files.find((file) => file.active);
  const earlier = files.filter((file) => !file.active);

  async function send(body: FormData | URLSearchParams, done: string): Promise<void> {
    body.set("displayedTarget", target);
    setBusy(true);
    setRefused("");
    setSaid(body instanceof FormData ? "Checking the file" : "Saving");
    pageSaves.report(SAVE_KEY, "saving", { quiet: true });
    let answer: ResumeAnswer | null = null;
    let lost = false;
    try {
      const response = await fetch(url, { method: "POST", body });
      answer = (await response.json().catch(() => null)) as ResumeAnswer | null;
    } catch {
      lost = true;
    }
    changeSettled();
    pageSaves.forget(SAVE_KEY);
    setBusy(false);
    if (answer?.ok) {
      setFiles(answer.files);
      return setSaid(done);
    }
    setSaid("");
    setRefused(answer?.reason ?? (lost ? LOST : UNREAD));
  }

  function upload(file: File): void {
    const body = new FormData();
    body.set("intent", "upload");
    body.set("file", file);
    void send(body, "The new file is in place.");
  }

  const command = (intent: "activate" | "delete", id: number, done: string) =>
    void send(new URLSearchParams({ intent, id: String(id) }), done);

  return (
    <>
      <SheetHead title="Résumé" />
      {active ? (
        <>
          <div className="adm-about-file">
            <Icon name="cv" />
            <div>{active.filename}</div>
            <b className="adm-sm">{pages(active.pages)}</b>
          </div>
          {active.checked ? null : <p role="alert">{UNCHECKED}</p>}
        </>
      ) : (
        <p className="adm-about-none">No résumé yet.</p>
      )}
      <p className="adm-mut">
        Hidden details such as author name and file paths are removed when you upload. Details saved
        inside a photo on the page are kept.
      </p>
      {off ? <p className="adm-mut">The Résumé page is switched off in Settings.</p> : null}
      {refused ? (
        <p className="adm-note" data-problem role="alert">
          {refused}
        </p>
      ) : null}
      <p className="adm-sm adm-mut" role="status">
        {said}
      </p>
      <div className="adm-about-actions">
        <Button disabled={busy} onClick={() => picker.current?.click()}>
          {active ? "Replace PDF" : "Upload PDF"}
        </Button>
        {active ? <FileLinks fileUrl={fileUrl} file={active} /> : null}
        <label htmlFor={pickerId} hidden>
          Résumé PDF
        </label>
        <input
          id={pickerId}
          ref={picker}
          type="file"
          name="resume"
          accept="application/pdf"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) upload(file);
          }}
        />
      </div>
      {earlier.length > 0 ? (
        <details className="adm-about-earlier">
          <summary>Other files ({earlier.length})</summary>
          <ul>
            {earlier.map((file) => (
              <li key={file.id}>
                <p>
                  {file.filename}
                  <span className="adm-sm adm-mut">
                    {[
                      pages(file.pages),
                      size(file.sizeBytes),
                      `uploaded ${file.uploadedAt.slice(0, 10)}`,
                      file.used ? "used before" : "never used",
                    ]
                      .filter(Boolean)
                      .join(", ")}
                  </span>
                </p>
                {file.checked ? null : <p className="adm-note">{UNCHECKED}</p>}
                <div className="adm-about-actions">
                  {file.checked ? (
                    <Button
                      disabled={busy}
                      aria-label={`Use this one, ${file.filename}`}
                      onClick={() => command("activate", file.id, "Visitors will get this file.")}
                    >
                      Use this one
                    </Button>
                  ) : null}
                  <FileLinks fileUrl={fileUrl} file={file} />
                  <Button
                    kind="ghost"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Remove ${file.filename}? The file is deleted.`)) {
                        command("delete", file.id, "The file is removed.");
                      }
                    }}
                  >
                    Remove<span className="adm-hidden"> {file.filename}</span>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}
