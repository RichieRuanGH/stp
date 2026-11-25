import { Module } from '@nestjs/common';
import { RiskReviewService } from './risk-review.service';

/**
 * The small part of the risk review that `stp` and `withdrawals` need: opening a review inside
 * their own transactions. It depends on nothing but the database, so both can import it without a
 * module cycle; the jobs and endpoints that need those modules live in `RiskReviewModule`.
 */
@Module({
  providers: [RiskReviewService],
  exports: [RiskReviewService],
})
export class RiskCoreModule {}
