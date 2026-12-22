import { contact } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../../lib/view";

export const generateMetadata = () => pageMetadata("/contact");

export default function ContactPage() {
  return show("contact", "/contact", contact);
}
