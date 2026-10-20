import type { Bilingual } from '@stp/shared';
import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';
import { Fragment, useMemo, type ReactNode } from 'react';
import { useT } from '../app/lang-state';

export type Column<T> = {
  readonly id: string;
  readonly header: Bilingual;
  readonly cell: (row: T) => ReactNode;
  /** `end` right-aligns (the prototype's `.r`). Use it for every amount column. */
  readonly align?: 'start' | 'end' | undefined;
  /** Monospace figures (the prototype's `.mono`). Use it for ids, assets and hashes. */
  readonly mono?: boolean | undefined;
  /** Extra prototype cell classes, e.g. `amt`, `num`, `age`. */
  readonly className?: string | undefined;
};

/**
 * The table, with the prototype's markup (console-prototype.html:692-694, rows at :716-725):
 *
 *   div.tablewrap > table > thead th(.r) / tbody tr[tabindex] td(.r .mono ...)
 *
 * An empty table renders the prototype's single `td.empty` row spanning every column, so the
 * headers stay visible and the message sits inside the table rather than below it.
 */
export function DataTable<T>({
  rows,
  columns,
  empty,
  onRowClick,
  isSelected,
  renderDetail,
}: {
  readonly rows: readonly T[];
  readonly columns: readonly Column<T>[];
  readonly empty: Bilingual;
  readonly onRowClick?: ((row: T) => void) | undefined;
  readonly isSelected?: ((row: T) => boolean) | undefined;
  /**
   * A panel under a row, spanning every column; null (or no function) for a row with none. For
   * rows that fold open, so the page owns which are open and this only draws what it is given.
   */
  readonly renderDetail?: ((row: T) => ReactNode) | undefined;
}) {
  const t = useT();

  const defs = useMemo<ColumnDef<T>[]>(
    () =>
      columns.map((c) => ({
        id: c.id,
        header: () => t(c.header),
        cell: (ctx) => c.cell(ctx.row.original),
      })),
    [columns, t],
  );

  const table = useReactTable({
    data: rows as T[],
    columns: defs,
    getCoreRowModel: getCoreRowModel(),
  });

  const byId = useMemo(() => new Map(columns.map((c) => [c.id, c])), [columns]);

  const cellClass = (c: Column<T> | undefined) =>
    [c?.align === 'end' ? 'r' : '', c?.mono ? 'mono' : '', c?.className ?? '']
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <div className="tablewrap">
      <table>
        <thead>
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id}>
              {hg.headers.map((h) => {
                const col = byId.get(h.column.id);
                return (
                  <th key={h.id} className={col?.align === 'end' ? 'r' : undefined} scope="col">
                    {flexRender(h.column.columnDef.header, h.getContext())}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={columns.length} className="empty">
                {t(empty)}
              </td>
            </tr>
          ) : (
            table.getRowModel().rows.map((r) => {
              const detail = renderDetail?.(r.original) ?? null;
              return (
                <Fragment key={r.id}>
                  <tr
                    className={isSelected?.(r.original) ? 'sel' : undefined}
                    tabIndex={onRowClick ? 0 : undefined}
                    onClick={onRowClick ? () => onRowClick(r.original) : undefined}
                    onKeyDown={
                      onRowClick
                        ? (e) => {
                            if (e.key === 'Enter') onRowClick(r.original);
                          }
                        : undefined
                    }
                  >
                    {r.getVisibleCells().map((cell) => (
                      <td key={cell.id} className={cellClass(byId.get(cell.column.id))}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ))}
                  </tr>
                  {detail !== null ? (
                    <tr className="subrow">
                      <td colSpan={columns.length}>{detail}</td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
