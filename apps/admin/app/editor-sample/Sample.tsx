"use client";

import { type Essay, EssayEditor } from "@myblog/ui/admin/editor/EssayEditor";

declare global {
  interface Window {
    essay?: Essay;
    reports?: number;
  }
}

function keep(essay: Essay): void {
  window.essay = essay;
  window.reports = (window.reports ?? 0) + 1;
}

export function EditorSample({ title, content }: Essay) {
  return (
    <div className="ed-beside">
      <EssayEditor title={title} content={content} onChange={keep} />
      <div />
    </div>
  );
}
