import "@myblog/ui/styles/admin/editor.css";
import { toEditor } from "@myblog/blocks/editor";
import { notFound } from "next/navigation";
import { PageFrame } from "../page-frame.tsx";
import { EditorSample } from "./Sample.tsx";
import { SAMPLES } from "./sample.ts";

/** The editor on sample words, for the browser tests only. It saves nothing. */
export default async function SamplePage({
  searchParams,
}: {
  searchParams: Promise<{ sample?: string }>;
}) {
  if (process.env.ADMIN_EDITOR_SAMPLE !== "1") notFound();
  const { sample = "mock" } = await searchParams;
  const make = Object.hasOwn(SAMPLES, sample) ? SAMPLES[sample] : undefined;
  if (!make) notFound();
  const { doc, notes } = make();
  return (
    <PageFrame>
      <EditorSample title="A test essay" content={toEditor(doc, notes)} />
    </PageFrame>
  );
}
