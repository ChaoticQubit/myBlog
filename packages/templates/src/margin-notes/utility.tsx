import type { PageData } from "@myblog/site/pages";
import { SearchPanel } from "@myblog/ui/SearchDialog";
import Link from "next/link";
import { Document } from "./parts";

const NO_PRIVACY_TEXT =
  "A privacy statement has not been published on this site yet. Nothing here describes how information is handled until one is.";

export function Search() {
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

export function Privacy({ data }: { data: PageData["privacy"] }) {
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">{data.title}</h1>
      </header>
      {data.body ? (
        <div className="prose prose-plain">
          <Document body={data.body} />
        </div>
      ) : (
        <p>{NO_PRIVACY_TEXT}</p>
      )}
    </article>
  );
}

export function NotFound({ data }: { data: PageData["notFound"] }) {
  return (
    <>
      <h1>Page not found</h1>
      <p>
        Nothing lives at this address. Go <Link href="/">home</Link>
        {data.writingHref ? (
          <>
            {" "}
            or browse the <Link href={data.writingHref}>writing</Link>
          </>
        ) : null}
        {data.searchHref ? (
          <>
            , or <Link href={data.searchHref}>search</Link> the site
          </>
        ) : null}
        .
      </p>
    </>
  );
}
