import { home } from "@myblog/site/pages/views";
import { pageMetadata, show, UNRELEASED_HOME } from "../lib/view";

export const generateMetadata = () => pageMetadata("/");

export default function HomePage() {
  return show("home", "/", home, UNRELEASED_HOME);
}
