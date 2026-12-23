import { resume } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../../lib/view";

export const generateMetadata = () => pageMetadata("/resume");

export default function ResumePage() {
  return show("resume", "/resume", resume);
}
