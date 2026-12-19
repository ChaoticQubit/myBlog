import { AdminNotice, PageIntro } from "./PageIntro";

export type HealthItem = {
  key: string;
  label: string;
  status: "ok" | "warn" | "error" | "not built";
  detail: string;
};

type Props = { items: readonly HealthItem[]; notice?: string };

/**
 * The health screen: one row per signal with its status in words, so colour is never the only cue.
 * Every string is rendered as text.
 */
export function HealthPanel({ items, notice }: Props) {
  return (
    <section className="health-panel">
      <h1>Health</h1>
      <PageIntro>
        A checklist of what is set up. Each row is one part of the site, with its state in words:
        ok, warn, error or not built. Nothing here is shown on the public site.
      </PageIntro>
      {notice ? <AdminNotice>{notice}</AdminNotice> : null}
      <dl>
        {items.map((item) => (
          <div key={item.key} data-key={item.key} data-status={item.status}>
            <dt>{item.label}</dt>
            <dd>
              <strong>{item.status}</strong> {item.detail}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
