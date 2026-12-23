import { ProjectsScreen } from "@myblog/ui/admin/ProjectScreens";
import { PageHead } from "@myblog/ui/admin/parts";
import { type Database, withDatabase } from "../../../lib/database.ts";
import { readCards, syncLogin } from "../../../lib/project-cards.ts";

const DOWN =
  "The projects could not be read from the database. Run scripts/preview.sh to start it, then reload this page.";

/**
 * The projects screen from real data. A failed read shows one fixed sentence; the reason goes to
 * the server log only, because it can name a role or an address.
 */
export async function ProjectsContent({
  database = withDatabase,
  log = console.error,
}: {
  database?: Database;
  log?: (...line: unknown[]) => void;
} = {}) {
  try {
    const { cards, login } = await database(async (connection) => ({
      cards: await readCards(connection),
      login: await syncLogin(connection),
    }));
    return <ProjectsScreen cards={cards} login={login} />;
  } catch (error) {
    log("the projects screen could not be read", error);
    return (
      <>
        <PageHead title="Projects" />
        <p className="adm-project-result" role="alert">
          {DOWN}
        </p>
      </>
    );
  }
}
