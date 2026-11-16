/**
 * Whether a Zai user may be paid into: only once Zai has approved the user, and only while the user
 * is not on hold. Until then the pay-in details (BSB, account number, BPAY reference) are neither
 * shown nor can a virtual account be created.
 *
 * Only `approved` counts. `approved_kyc_check` (passed review, flagged for underwriting) is held back
 * on purpose: the rule is "approved before it can receive", and Zai has not said such a user may.
 * A state or hold flag that has not been read yet blocks as well, since nothing proves it is fine.
 *
 * Returns why receiving is blocked, or null when it is allowed.
 */
export function receivingBlock(
  verificationState: string | null | undefined,
  heldState: boolean | null | undefined,
): string | null {
  if (verificationState == null || heldState == null) {
    return 'The verification state has not been read from Zai yet. Refresh it.';
  }
  if (heldState) return 'The user is on hold at Zai.';
  if (verificationState !== 'approved') {
    return `Zai has not approved this user yet (state: ${verificationState}).`;
  }
  return null;
}
