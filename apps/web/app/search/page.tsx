import { search } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../../lib/view";

export const generateMetadata = () => pageMetadata("/search");

export default function SearchPage() {
  return show("search", "/search", search);
}
