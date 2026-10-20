import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LangProvider, useLang } from '../app/lang-state';
import { DataTable, type Column } from './DataTable';

/** Lets a test flip the language from inside the provider, the way the top bar does. */
function LangToggle() {
  const { setLang } = useLang();
  return (
    <button type="button" onClick={() => setLang('zh')}>
      to-zh
    </button>
  );
}

type Row = { readonly id: string; readonly amount: string };

const columns: readonly Column<Row>[] = [
  { id: 'id', header: { en: 'Transaction no', zh: '交易号' }, cell: (r) => r.id },
  {
    id: 'amount',
    header: { en: 'Amount', zh: '金额' },
    cell: (r) => r.amount,
    align: 'end',
    mono: true,
  },
];

const wrap = (ui: ReactNode) => render(<LangProvider>{ui}</LangProvider>);
const EMPTY = { en: 'No deposits match these filters.', zh: '没有符合条件的入金。' };

describe('DataTable', () => {
  it('renders the empty state as one row spanning every column', () => {
    // The prototype's td.empty row (console-prototype.html:725): the message sits inside the
    // table, under the headers, rather than below it.
    wrap(<DataTable rows={[]} columns={columns} empty={EMPTY} />);
    const cell = screen.getByText('No deposits match these filters.');
    expect(cell.tagName.toLowerCase()).toBe('td');
    expect(cell).toHaveClass('empty');
    expect(cell).toHaveAttribute('colspan', String(columns.length));
    expect(screen.queryAllByRole('row')).toHaveLength(2); // header + the empty row
  });

  it('still renders the header row when empty, so the shape of the data is visible', () => {
    wrap(<DataTable rows={[]} columns={columns} empty={EMPTY} />);
    expect(screen.getByRole('columnheader', { name: 'Transaction no' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Amount' })).toBeInTheDocument();
  });

  it('renders a row per record', () => {
    wrap(
      <DataTable
        rows={[
          { id: 'DP-1', amount: '1000.00' },
          { id: 'DP-2', amount: '2.5' },
        ]}
        columns={columns}
        empty={EMPTY}
      />,
    );
    expect(screen.getByText('DP-1')).toBeInTheDocument();
    expect(screen.getByText('2.5')).toBeInTheDocument();
    expect(screen.queryAllByRole('row')).toHaveLength(3);
  });

  it('right-aligns and monospaces an amount column', () => {
    wrap(<DataTable rows={[{ id: 'DP-1', amount: '1000.00' }]} columns={columns} empty={EMPTY} />);
    // The prototype's classes: `.r` right-aligns, `.mono` sets tabular monospace figures.
    const cell = screen.getByText('1000.00');
    expect(cell).toHaveClass('r');
    expect(cell).toHaveClass('mono');
  });

  it('renders an amount exactly as given, never reformatted', () => {
    // Global Constraints: amounts are never rounded. A table that prettifies
    // "0.000000000000000001" into "0.00" is the bug this guards.
    wrap(
      <DataTable
        rows={[{ id: 'DP-1', amount: '0.000000000000000001' }]}
        columns={columns}
        empty={EMPTY}
      />,
    );
    expect(screen.getByText('0.000000000000000001')).toBeInTheDocument();
  });

  it('translates the headers', async () => {
    const user = userEvent.setup();
    wrap(
      <>
        <LangToggle />
        <DataTable rows={[]} columns={columns} empty={EMPTY} />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'to-zh' }));
    expect(screen.getByRole('columnheader', { name: '交易号' })).toBeInTheDocument();
    expect(screen.getByText('没有符合条件的入金。')).toBeInTheDocument();
  });

  it('calls back on a row click when the table is clickable', async () => {
    const onRowClick = vi.fn();
    const user = userEvent.setup();
    wrap(
      <DataTable
        rows={[{ id: 'DP-1', amount: '1' }]}
        columns={columns}
        empty={EMPTY}
        onRowClick={onRowClick}
      />,
    );
    await user.click(screen.getByText('DP-1'));
    expect(onRowClick).toHaveBeenCalledWith({ id: 'DP-1', amount: '1' });
  });

  it('exposes a clickable row to the keyboard', async () => {
    const onRowClick = vi.fn();
    const user = userEvent.setup();
    wrap(
      <DataTable
        rows={[{ id: 'DP-1', amount: '1' }]}
        columns={columns}
        empty={EMPTY}
        onRowClick={onRowClick}
      />,
    );
    await user.tab();
    await user.keyboard('{Enter}');
    expect(onRowClick).toHaveBeenCalledOnce();
  });

  it('leaves rows unfocusable when there is nothing to open', () => {
    wrap(<DataTable rows={[{ id: 'DP-1', amount: '1' }]} columns={columns} empty={EMPTY} />);
    const row = screen.getByText('DP-1').closest('tr');
    expect(row).not.toHaveAttribute('tabindex');
  });

  // Review Focus 3.
  it('keeps the table inside a horizontally scrollable wrapper, not the page', () => {
    const { container } = wrap(<DataTable rows={[]} columns={columns} empty={EMPTY} />);
    const wrapper = container.firstElementChild;
    expect(wrapper).toHaveClass('tablewrap');
    expect(wrapper?.querySelector('table')).not.toBeNull();
  });
});
