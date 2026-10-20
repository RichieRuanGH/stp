import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LangProvider } from '../app/lang-state';
import { Drawer } from './Drawer';
import { EmptyState } from './EmptyState';
import { FormField } from './FormField';
import { FrozenField } from './FrozenField';
import { Pager } from './Pager';
import { StatusBadge } from './StatusBadge';

const wrap = (ui: ReactNode) => render(<LangProvider>{ui}</LangProvider>);

describe('StatusBadge', () => {
  it('renders the label and the token class for each status', () => {
    for (const [status, cls] of [
      ['NEW', 's-new'],
      ['PROCESSING', 's-proc'],
      ['WAITING_CONFIRM', 's-wait'],
      ['DONE', 's-done'],
      ['FAILED', 's-fail'],
    ] as const) {
      const { container, unmount } = wrap(<StatusBadge status={status} />);
      expect(container.querySelector(`.st.${cls}`), `${status} class`).not.toBeNull();
      unmount();
    }
  });

  it('shows a Waiting Confirm reason underneath when given one', () => {
    wrap(
      <StatusBadge
        status="WAITING_CONFIRM"
        sub={{ en: 'Customer not matched', zh: '客户未匹配' }}
      />,
    );
    expect(screen.getByText('Waiting Confirm')).toBeInTheDocument();
    expect(screen.getByText('Customer not matched')).toBeInTheDocument();
  });
});

describe('EmptyState', () => {
  it('renders the message, so a zero-row table never looks broken', () => {
    wrap(
      <EmptyState
        message={{
          en: 'No deposits match these filters. Clear the search or pick another stage.',
          zh: '没有符合条件的入金。请清空搜索或选择其他节点。',
        }}
      />,
    );
    expect(screen.getByText(/No deposits match these filters/)).toBeInTheDocument();
  });
});

describe('Pager', () => {
  it('disables both buttons at zero rows', () => {
    wrap(<Pager total={0} shown={0} />);
    expect(screen.getByRole('button', { name: /Previous/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Next/ })).toBeDisabled();
  });

  it('enables Next when there is more to show', async () => {
    const onNext = vi.fn();
    const user = userEvent.setup();
    wrap(<Pager total={334} shown={17} onNext={onNext} />);
    await user.click(screen.getByRole('button', { name: /Next/ }));
    expect(onNext).toHaveBeenCalledOnce();
  });

  it('shows the count line', () => {
    wrap(<Pager total={334} shown={17} />);
    expect(screen.getByText(/17/)).toBeInTheDocument();
    expect(screen.getByText(/334/)).toBeInTheDocument();
  });
});

describe('FormField', () => {
  it('links the label to the control and marks it required', () => {
    wrap(
      <FormField label={{ en: 'Transaction ID', zh: '交易号' }} htmlFor="txn" required>
        <input id="txn" />
      </FormField>,
    );
    expect(screen.getByLabelText(/Transaction ID/)).toBeInTheDocument();
    expect(screen.getByText('*')).toBeInTheDocument();
  });

  it('renders the hint when there is no error', () => {
    wrap(
      <FormField
        label={{ en: 'BSB', zh: 'BSB' }}
        hint={{ en: '6 digits, e.g. 062-000', zh: '6 位数字，例如 062-000' }}
        htmlFor="bsb"
      >
        <input id="bsb" />
      </FormField>,
    );
    expect(screen.getByText('6 digits, e.g. 062-000')).toBeInTheDocument();
  });

  it('replaces the hint with the error and announces it', () => {
    wrap(
      <FormField
        label={{ en: 'BSB', zh: 'BSB' }}
        hint={{ en: '6 digits, e.g. 062-000', zh: '6 位数字，例如 062-000' }}
        error="BSB must be 6 digits"
        htmlFor="bsb"
      >
        <input id="bsb" />
      </FormField>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('BSB must be 6 digits');
    expect(screen.queryByText('6 digits, e.g. 062-000')).not.toBeInTheDocument();
  });
});

describe('FrozenField', () => {
  // CLAUDE.md: "Frozen fields are never offered as edits."
  it('renders the value as text with no form control at all', () => {
    const { container } = wrap(
      <FrozenField
        label={{ en: 'Account format', zh: '账户格式' }}
        value="AU_BSB"
        reason={{
          en: 'Cannot change after creation. Disable this entry and add a new one.',
          zh: '创建后不可修改。请停用该条目并新增一条。',
        }}
      />,
    );
    expect(screen.getByText('AU_BSB')).toBeInTheDocument();
    expect(container.querySelector('input')).toBeNull();
    expect(container.querySelector('select')).toBeNull();
    expect(container.querySelector('textarea')).toBeNull();
    expect(screen.getByText(/Cannot change after creation/)).toBeInTheDocument();
  });
});

describe('Drawer', () => {
  it('renders nothing when closed', () => {
    wrap(
      <Drawer open={false} title={{ en: 'Deposit', zh: '入金' }} onClose={() => {}}>
        <p>body</p>
      </Drawer>,
    );
    expect(screen.queryByText('body')).not.toBeInTheDocument();
  });

  it('is a labelled dialog when open', () => {
    wrap(
      <Drawer open title={{ en: 'Deposit', zh: '入金' }} onClose={() => {}}>
        <p>body</p>
      </Drawer>,
    );
    expect(screen.getByRole('dialog', { name: 'Deposit' })).toBeInTheDocument();
  });

  it('closes on Escape and on the close button', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    wrap(
      <Drawer open title={{ en: 'Deposit', zh: '入金' }} onClose={onClose}>
        <p>body</p>
      </Drawer>,
    );
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: /Close/ }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('does not close when the panel body is clicked', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    wrap(
      <Drawer open title={{ en: 'Deposit', zh: '入金' }} onClose={onClose}>
        <p>body</p>
      </Drawer>,
    );
    await user.click(screen.getByText('body'));
    expect(onClose).not.toHaveBeenCalled();
  });
});
