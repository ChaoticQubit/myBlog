import Link from "next/link";

export default function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <p>
        Nothing lives at this address. Go <Link href="/">home</Link> or browse the{" "}
        <Link href="/writing">writing</Link>, or <Link href="/search">search</Link> the site.
      </p>
    </>
  );
}
