import { articles } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../../lib/view";

export const generateMetadata = () => pageMetadata("/writing");

export default function WritingPage() {
  return show("articles", "/writing", (site) => articles(site));
}
