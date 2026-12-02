import { Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { GlobalExceptionFilter } from './common/http/filters';
import {
  AccessTokenAuthGuard,
  CsrfOriginGuard,
  PermissionsGuard,
} from './common/http/guards';
import { ActorContextBuilderService } from './common/http/services';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './infrastructure/database/prisma.module';
import { PersistenceModule } from './infrastructure/persistence/persistence.module';
import { AccessManagementModule } from './modules/access-management/access-management.module';
import { IdentityAccessModule } from './modules/identity-access/identity-access.module';
import { VacancyModule } from './modules/vacancy/vacancy.module';

@Module({
  imports: [
    PrismaModule,
    PersistenceModule,
    HealthModule,
    AccessManagementModule,
    IdentityAccessModule,
    VacancyModule,
  ],
  providers: [
    ActorContextBuilderService,
    // Global guard registration order (strictly preserved by NestJS):
    // 1. AccessTokenAuthGuard -> builds trusted request.actor & request.authSource
    // 2. CsrfOriginGuard      -> enforces CSRF Origin + X-Requested-With on cookie mutations & @RequireCookieCsrf
    // 3. PermissionsGuard     -> enforces authorization & default-deny
    {
      provide: APP_GUARD,
      useClass: AccessTokenAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: CsrfOriginGuard,
    },
    {
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
    {
      provide: APP_FILTER,
      useClass: GlobalExceptionFilter,
    },
  ],
})
export class AppModule {}
