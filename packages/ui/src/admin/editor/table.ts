import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import type { Node as ProseNode } from "@tiptap/pm/model";
import { Plugin, type Transaction } from "@tiptap/pm/state";

function tidyTable(tr: Transaction, table: ProseNode, start: number): void {
  const { tableCell, tableHeader } = table.type.schema.nodes;
  if (!tableCell || !tableHeader) return;
  const align: unknown[] = [];
  table.forEach((row, rowOffset, r) => {
    row.forEach((cell, cellOffset, c) => {
      if (r === 0) align.push(cell.attrs.align);
      const attrs = {
        colspan: 1,
        rowspan: 1,
        colwidth: null,
        align: r === 0 || c >= align.length ? cell.attrs.align : align[c],
      };
      const type = r === 0 ? tableHeader : tableCell;
      const same = Object.entries(attrs).every(([key, value]) => cell.attrs[key] === value);
      if (cell.type === type && same) return;
      tr.setNodeMarkup(start + 1 + rowOffset + 1 + cellOffset, type, attrs);
    });
  });
}

/** Keeps a table to what a document holds: one header row, unmerged cells, aligned by column. */
const shape = new Plugin({
  appendTransaction: (transactions, _, state) => {
    if (!transactions.some((tr) => tr.docChanged)) return null;
    const { tr } = state;
    state.doc.descendants((node, pos) => {
      if (node.type.name !== "table") return true;
      tidyTable(tr, node, pos);
      return false;
    });
    return tr.docChanged ? tr : null;
  },
});

export const tableExtensions = [
  Table.extend({
    addProseMirrorPlugins() {
      return [...(this.parent?.() ?? []), shape];
    },
  }),
  TableRow.extend({ content: "(tableCell | tableHeader)+" }),
  TableHeader.extend({ content: "paragraph" }),
  TableCell.extend({ content: "paragraph" }),
];
