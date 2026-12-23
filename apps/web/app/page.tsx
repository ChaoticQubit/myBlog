import { UNRELEASED_HOME } from "@myblog/site/pages/unreleased";
import { home } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../lib/view";

export const generateMetadata = () => pageMetadata("/");

export default function HomePage() {
  return show("home", "/", home, UNRELEASED_HOME);
}
