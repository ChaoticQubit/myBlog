import { privacy } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../../lib/view";

export const generateMetadata = () => pageMetadata("/privacy");

export default function PrivacyPage() {
  return show("privacy", "/privacy", privacy);
}
