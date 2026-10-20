/**
 * How a customer is named wherever a person has to choose one or tell two apart.
 *
 * Two customers can have the same name (one closed, a new one renamed to it), and a name alone
 * then points at both. The id does not: the last 8 characters are the random part of the UUID
 * (the front of a UUIDv7 is a timestamp, so customers made close together share it).
 */
export const shortId = (customerId: string): string => customerId.slice(-8);

export const customerLabel = (name: string, customerId: string): string =>
  `${name} · ${shortId(customerId)}`;
