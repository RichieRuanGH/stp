import { useQuery } from '@tanstack/react-query';
import { approvalsRequired } from '../api/iam';

/**
 * Whether a kind of change currently needs a second person, so a form can ask for a reason — and
 * say "submit for approval" — only where that is what will happen. False while it is not known
 * (loading, or a viewer who may not ask): the API decides in any case, and answers 400
 * `REASON_REQUIRED` if a reason was needed.
 */
export function useApprovalRequired(type: string): boolean {
  const { data } = useQuery({
    queryKey: ['approval-required'],
    queryFn: approvalsRequired,
    staleTime: 30_000,
    retry: false,
  });
  return data?.[type] === true;
}
