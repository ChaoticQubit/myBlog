import { unfinished } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../../lib/view";

export const generateMetadata = () => pageMetadata("/unfinished");

export default function UnfinishedPage() {
  return show("unfinished", "/unfinished", unfinished);
}
