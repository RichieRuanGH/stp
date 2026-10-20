import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service';

/**
 * Global, because every module that writes anything needs it: thirteen deferred triggers
 * refuse a transaction that changes a row without an audit event in it. A module that could
 * forget to import this would be a module that can write unaudited changes.
 */
@Global()
@Module({ providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
