import { shelf } from "@myblog/site/pages/views";
import { pageMetadata, show } from "../../lib/view";

export const generateMetadata = () => pageMetadata("/shelf");

export default function ShelfPage() {
  return show("shelf", "/shelf", shelf);
}
