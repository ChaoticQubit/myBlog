import { publishedEntries, WritingIndex } from "./writing-index";

export const metadata = { title: "Writing" };

export default function WritingPage() {
  return <WritingIndex entries={publishedEntries()} filter={{}} />;
}
