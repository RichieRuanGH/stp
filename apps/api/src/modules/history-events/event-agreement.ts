import type { AccountEvent } from '@stp/rooroo-ex-client';

/**
 * Two decimal strings are the same number: `1.50` and `1.5` are, `-0` and `0` are. Compared as text
 * after normalising, never as floats.
 */
export function sameDecimal(a: string, b: string): boolean {
  return normalise(a) === normalise(b);
}

function normalise(value: string): string {
  let text = value.trim();
  let negative = false;
  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1);
  } else if (text.startsWith('+')) {
    text = text.slice(1);
  }
  const [whole = '0', fraction = ''] = text.split('.');
  const w = whole.replace(/^0+(?=\d)/, '') || '0';
  const f = fraction.replace(/0+$/, '');
  const zero = w === '0' && f === '';
  return `${negative && !zero ? '-' : ''}${w}${f ? `.${f}` : ''}`;
}

function negate(amount: string): string {
  const t = amount.trim();
  return t.startsWith('-') ? t.slice(1) : `-${t}`;
}

/**
 * Why an event found for a deposit's external transaction id is NOT that deposit's credit, or null
 * when it agrees: a Deposit, in the currency that was sent, for the amount that was sent. Finding
 * an event by the id is not enough to call the credit proved — the id could belong to something
 * else — so the three are checked, and a difference is reported rather than hidden.
 */
export function depositDisagreement(
  event: AccountEvent,
  sent: { readonly currency: string; readonly amount: string },
): string | null {
  if (event.eventType !== 'Deposit') return `the event is a ${event.eventType}, not a Deposit`;
  if (event.currency !== sent.currency) {
    return `its currency is ${event.currency}, the credit's is ${sent.currency}`;
  }
  if (!sameDecimal(event.amount, sent.amount)) {
    return `its amount is ${event.amount}, the credit's is ${sent.amount}`;
  }
  return null;
}

/**
 * As `depositDisagreement`, for a withdrawal: a Withdraw, in the order's currency, with Integral's
 * sign — the event's amount is the order's amount made negative.
 */
export function withdrawalDisagreement(
  event: AccountEvent,
  order: { readonly currency: string; readonly amount: string },
): string | null {
  if (event.eventType !== 'Withdraw') return `the event is a ${event.eventType}, not a Withdraw`;
  if (event.currency !== order.currency) {
    return `its currency is ${event.currency}, the order's is ${order.currency}`;
  }
  const expected = negate(order.amount);
  if (!sameDecimal(event.amount, expected)) {
    return `its amount is ${event.amount}, the order's is ${expected}`;
  }
  return null;
}
