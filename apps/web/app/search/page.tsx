import { SearchPanel } from "@myblog/ui/SearchDialog";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Search",
  robots: { index: false, follow: true },
};

export default function SearchPage() {
  return (
    <section className="search-page" aria-labelledby="search-heading">
      <h1 id="search-heading" className="reading-title">
        Search
      </h1>
      <SearchPanel variant="page" />
      <noscript>
        <p>Search needs JavaScript. The writing and project pages are linked from the menu.</p>
      </noscript>
    </section>
  );
}
