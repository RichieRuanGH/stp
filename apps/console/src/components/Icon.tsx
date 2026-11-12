import type { IconKey } from '@stp/shared';
import type { SVGProps } from 'react';

/**
 * The prototype's icon set (console-prototype.html:394-413), as path data.
 * Stroke, size and colour come from CSS so the rail can tint them with --signal.
 */
const PATHS: Record<IconKey, string> = {
  grid: '<path d="M4 4h7v7H4zM13 4h7v4h-7zM13 10h7v10h-7zM4 13h7v7H4z"/>',
  down: '<path d="M12 4v12M6 10l6 6 6-6M5 20h14"/>',
  up: '<path d="M12 20V8M6 14l6-6 6 6M5 4h14"/>',
  alert: '<path d="M12 3 2 20h20L12 3z"/><path d="M12 10v4M12 17v.5"/>',
  swap: '<path d="M4 8h13l-3-3M20 16H7l3 3"/>',
  check: '<path d="M4 12l5 5L20 6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.5M4 12h.5M4 18h.5"/>',
  plug: '<path d="M9 3v5M15 3v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  bug: '<path d="M8 8h8v8a4 4 0 0 1-8 0zM12 4v4M4 12h4M16 12h4M5 18l3-2M19 18l-3-2"/>',
  chart: '<path d="M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3"/>',
  shield: '<path d="M12 3 4 6v6c0 5 4 8 8 9 4-1 8-4 8-9V6z"/>',
  key: '<circle cx="8" cy="14" r="4"/><path d="m11 11 9-9M17 5l2 2"/>',
  users:
    '<circle cx="9" cy="8" r="3.5"/><path d="M2 20c.8-3.5 3.5-5 7-5s6.2 1.5 7 5M16 4.5a3.5 3.5 0 0 1 0 7M18 15c2 .6 3.4 2.2 4 5"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  scroll:
    '<path d="M7 3h11v15a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3v-2h11v2a3 3 0 0 0 3 3M7 3a3 3 0 0 0-3 3v1h3"/>',
  cog: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/>',
  // A pen (Manual entry). Not in the prototype's set.
  edit: '<path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3"/>',
  // A clock (History Events). Not in the prototype's set.
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};

/** The brand mark, verbatim from console-prototype.html:372. */
export function BrandMark({ size = 30 }: { readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 30 30" aria-hidden="true">
      <rect
        x="1"
        y="1"
        width="28"
        height="28"
        rx="7"
        fill="none"
        stroke="var(--signal)"
        strokeWidth="1.5"
      />
      <path
        d="M7 19h5l3-8 3 8h5"
        fill="none"
        stroke="var(--signal)"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The group-header chevron, verbatim from console-prototype.html:588 (`const chev`). */
export function Chevron() {
  return (
    <svg className="chev" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 10l4 4 4-4" />
    </svg>
  );
}

/** The top-bar search glyph, verbatim from console-prototype.html:383. */
export function SearchGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

type Props = { readonly name: IconKey } & Omit<
  SVGProps<SVGSVGElement>,
  'dangerouslySetInnerHTML' | 'children'
>;

export function Icon({ name, ...rest }: Props) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      // The path data is a module constant, never user input.
      dangerouslySetInnerHTML={{ __html: PATHS[name] }}
      {...rest}
    />
  );
}
