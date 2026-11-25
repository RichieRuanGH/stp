import { WAITING_CONFIRM_REASONS } from '@stp/shared';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LangProvider } from '../app/lang-state';
import { StagePipeline, type StageCounts } from './StagePipeline';

const ZERO: StageCounts = {
  all: 0,
  NEW: 0,
  PROCESSING: 0,
  WAITING_CONFIRM: 0,
  DONE: 0,
  FAILED: 0,
};

const wrap = (ui: ReactNode) => render(<LangProvider>{ui}</LangProvider>);

const stageNames = (container: HTMLElement) =>
  [...container.querySelectorAll('button.stage .lbl')].map((x) => x.textContent ?? '');

describe('StagePipeline', () => {
  it('renders a stage button per status', () => {
    wrap(<StagePipeline counts={ZERO} active="all" onPick={() => {}} />);
    for (const label of ['New', 'Processing', 'Waiting Confirm', 'Done', 'Failed']) {
      expect(screen.getByRole('button', { name: new RegExp(label) })).toBeInTheDocument();
    }
  });

  it('follows the prototype layout: two sequential stages, then three outcomes', () => {
    // NEW -> PROCESSING -> branch -> { DONE, WAITING_CONFIRM, FAILED } (console-prototype.html:675-679)
    const { container } = wrap(<StagePipeline counts={ZERO} active="all" onPick={() => {}} />);
    expect(stageNames(container)).toEqual([
      'New',
      'Processing',
      'Done',
      'Waiting Confirm',
      'Failed',
    ]);
    expect(container.querySelector('svg.branch')).not.toBeNull();
    expect(container.querySelectorAll('.outcomes button.stage')).toHaveLength(3);
  });

  it('shows zero counts rather than hiding a stage with no rows', () => {
    const { container } = wrap(<StagePipeline counts={ZERO} active="all" onPick={() => {}} />);
    const values = [...container.querySelectorAll('button.stage .val')].map((x) => x.textContent);
    expect(values).toEqual(['0', '0', '0', '0', '0']);
  });

  it('shows real counts when there are rows', () => {
    wrap(
      <StagePipeline
        counts={{ all: 334, NEW: 4, PROCESSING: 2, WAITING_CONFIRM: 9, DONE: 318, FAILED: 1 }}
        active="all"
        onPick={() => {}}
      />,
    );
    expect(screen.getByRole('button', { name: /Waiting Confirm/ })).toHaveTextContent('9');
    expect(screen.getByRole('button', { name: /Done/ })).toHaveTextContent('318');
  });

  it('marks the active stage as pressed', () => {
    wrap(<StagePipeline counts={ZERO} active="WAITING_CONFIRM" onPick={() => {}} />);
    expect(screen.getByRole('button', { name: /Waiting Confirm/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: /^New/ })).toHaveAttribute('aria-pressed', 'false');
  });

  it('reports the picked stage, and clears it when the selected stage is clicked again', async () => {
    const onPick = vi.fn();
    const user = userEvent.setup();
    const { rerender } = wrap(<StagePipeline counts={ZERO} active="all" onPick={onPick} />);
    await user.click(screen.getByRole('button', { name: /Done/ }));
    expect(onPick).toHaveBeenLastCalledWith('DONE');

    rerender(
      <LangProvider>
        <StagePipeline counts={ZERO} active="DONE" onPick={onPick} />
      </LangProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Done/ }));
    expect(onPick).toHaveBeenLastCalledWith('all');
  });

  it('offers "Show all stages" only while a filter is active', async () => {
    const onPick = vi.fn();
    const user = userEvent.setup();
    const { rerender } = wrap(<StagePipeline counts={ZERO} active="all" onPick={onPick} />);
    expect(screen.queryByRole('button', { name: /Show all stages/ })).toBeNull();

    rerender(
      <LangProvider>
        <StagePipeline counts={ZERO} active="FAILED" onPick={onPick} />
      </LangProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Show all stages/ }));
    expect(onPick).toHaveBeenLastCalledWith('all');
  });

  it('renders one Waiting Confirm reason chip for each reason and reports a pick', async () => {
    const onPickReason = vi.fn();
    const user = userEvent.setup();
    const { container } = wrap(
      <StagePipeline counts={ZERO} active="all" onPick={() => {}} onPickReason={onPickReason} />,
    );
    expect(container.querySelectorAll('.waitsubs .chip')).toHaveLength(
      WAITING_CONFIRM_REASONS.length,
    );
    await user.click(screen.getByRole('button', { name: /Customer not matched/ }));
    expect(onPickReason).toHaveBeenCalledWith('NO_CUSTOMER_MATCH');
  });

  it('is a labelled region so the filter is findable by assistive tech', () => {
    wrap(<StagePipeline counts={ZERO} active="all" onPick={() => {}} />);
    expect(screen.getByRole('region', { name: /Deposit pipeline/ })).toBeInTheDocument();
  });
});
