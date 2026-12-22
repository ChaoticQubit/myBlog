import { home } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../lib/view";

const UNRELEASED = {
  name: "My site",
  bio: "Nothing has been published here yet.",
  links: {},
  articles: [],
  projects: [],
  now: {},
};

export const generateMetadata = () => pageMetadata("/");

export default function HomePage() {
  return show("home", "/", home, UNRELEASED);
}
