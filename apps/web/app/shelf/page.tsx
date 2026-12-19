import { ShelfLog } from "@myblog/ui/ShelfLog";
import { loadShelf } from "../../lib/shelf";

export const metadata = { title: "Shelf" };

export default async function ShelfPage() {
  const entries = await loadShelf();
  return (
    <article className="reading">
      <header className="reading-head">
        <h1 className="reading-title">Shelf</h1>
      </header>
      <ShelfLog entries={entries} />
    </article>
  );
}
