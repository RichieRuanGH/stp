import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Icon } from './Icon';

describe('Icon', () => {
  it('renders a 24x24 stroked svg marked decorative', () => {
    render(<Icon name="grid" data-testid="i" />);
    const svg = screen.getByTestId('i');
    expect(svg.tagName.toLowerCase()).toBe('svg');
    expect(svg).toHaveAttribute('viewBox', '0 0 24 24');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
  });

  it('renders the prototype path data for each navigation icon', () => {
    const { container } = render(
      <>
        <Icon name="down" />
        <Icon name="alert" />
        <Icon name="cog" />
      </>,
    );
    const html = container.innerHTML;
    expect(html).toContain('M12 4v12M6 10l6 6 6-6M5 20h14');
    expect(html).toContain('M12 3 2 20h20L12 3z');
    expect(html).toContain('M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2');
  });

  it('covers all 20 icon keys used by the navigation inventory', () => {
    const keys = [
      'grid',
      'down',
      'alert',
      'up',
      'swap',
      'check',
      'user',
      'list',
      'plug',
      'file',
      'bug',
      'chart',
      'shield',
      'key',
      'users',
      'lock',
      'scroll',
      'cog',
      'edit',
      'clock',
    ] as const;
    for (const k of keys) {
      const { container, unmount } = render(<Icon name={k} />);
      expect(container.querySelector('svg')?.innerHTML, `${k} has no path data`).not.toBe('');
      unmount();
    }
  });
});
