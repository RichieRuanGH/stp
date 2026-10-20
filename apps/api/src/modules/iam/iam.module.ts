import { Module } from '@nestjs/common';
import { ApprovalsController } from './approvals/approvals.controller';
import { ApprovalsService } from './approvals/approvals.service';
import { PolicyController } from './policy/policy.controller';
import { PolicyService } from './policy/policy.service';
import { RolesController } from './roles/roles.controller';
import { RolesService } from './roles/roles.service';
import { UserApprovalHandlers } from './users/user-approval-handlers';
import { UserChanges } from './users/user-changes';
import { UsersController } from './users/users.controller';
import { UsersService } from './users/users.service';

/**
 * Who may use the console and what a second person has to approve.
 *
 * Users, roles, the sign-in and approval policy, and the approval queue. The approval queue is
 * exported: the modules that own other kinds of request (customers, whitelist, deposits) register
 * their handlers with it and open requests through it.
 */
@Module({
  controllers: [UsersController, RolesController, PolicyController, ApprovalsController],
  providers: [
    ApprovalsService,
    UserChanges,
    UsersService,
    RolesService,
    PolicyService,
    UserApprovalHandlers,
  ],
  exports: [ApprovalsService],
})
export class IamModule {}
