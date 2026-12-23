import { When } from "./MakeLive";
import { Button, Row, Rows, Sheet } from "./parts";

type Said = { role: "status" | "alert"; words: string };

const BACKUP: Readonly<Record<string, Said>> = {
  done: { role: "status", words: "The backup is made." },
  failed: { role: "alert", words: "The backup could not be made. Try again." },
  "not-running": {
    role: "alert",
    words: "The backup service is not running, so no backup was made.",
  },
};

const DOWNLOAD: Readonly<Record<string, Said>> = {
  failed: { role: "alert", words: "The download could not be made. Try again." },
  "too-large": {
    role: "alert",
    words: "There is too much to put in one download, so nothing was downloaded.",
  },
};

const said = (all: Readonly<Record<string, Said>>, key: string | undefined) =>
  key !== undefined && Object.hasOwn(all, key) ? all[key] : undefined;

export function DataPanel({
  lastBackup,
  backup,
  download,
}: {
  lastBackup: string | null;
  backup?: string;
  download?: string;
}) {
  const notice = said(BACKUP, backup) ?? said(DOWNLOAD, download);
  return (
    <div className="adm-data">
      {notice ? (
        <p className="adm-notice" role={notice.role}>
          {notice.words}
        </p>
      ) : null}
      <Sheet>
        <Rows>
          <Row title="Download everything" note="Essays as Markdown, the rest as JSON">
            <form method="post" action="/settings/download">
              <Button type="submit" aria-label="Download everything">
                Download
              </Button>
            </form>
          </Row>
          <Row
            title="Back up now"
            note={
              <>
                One is also made before each Make it live.{" "}
                {lastBackup ? (
                  <>
                    Last one: <When iso={lastBackup} />
                  </>
                ) : (
                  "No backup yet."
                )}
              </>
            }
          >
            <form method="post" action="/settings/backup">
              <Button type="submit" aria-label="Back up now">
                Back up
              </Button>
            </form>
          </Row>
          <Row title="Go back to an earlier version" note="Every Make it live is kept">
            <a className="adm-btn" href="/live#earlier" aria-label="Choose an earlier version">
              Choose
            </a>
          </Row>
        </Rows>
      </Sheet>
    </div>
  );
}
