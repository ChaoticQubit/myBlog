import { notFound } from "@myblog/site/pages/views";
import { show } from "../lib/view";

export default function NotFound() {
  return show("notFound", "", notFound, {});
}
