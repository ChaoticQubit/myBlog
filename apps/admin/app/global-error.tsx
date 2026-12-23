"use client";

import "@myblog/ui/styles/index.css";

/**
 * The page for a crash of the whole layout. It replaces the framework's own, which carries
 * a style element the content security policy refuses.
 */
export default function GlobalError() {
  return (
    <html lang="en">
      <head>
        <title>Admin error</title>
      </head>
      <body>
        <main>
          <h1>Something went wrong</h1>
          <p>
            <a href="/">Back to the dashboard</a>
          </p>
        </main>
      </body>
    </html>
  );
}
