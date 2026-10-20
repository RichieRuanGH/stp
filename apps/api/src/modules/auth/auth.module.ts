import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { PasswordService } from './password.service';

/**
 * Sign-in, sessions and the guards.
 *
 * Global because `SessionGuard` is registered application-wide and has to be able to resolve
 * `AuthService` from any module's context.
 */
@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, PasswordService],
  exports: [AuthService, PasswordService],
})
export class AuthModule {}
