import { about } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../../lib/view";

export const generateMetadata = () => pageMetadata("/about");

export default function AboutPage() {
  return show("about", "/about", about);
}
