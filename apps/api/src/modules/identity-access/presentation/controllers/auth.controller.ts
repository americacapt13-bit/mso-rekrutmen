import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  InternalServerErrorException,
  Optional,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import type { ApiResponse } from '@repo/shared-types';
import type { Response } from 'express';
import {
  ActorContext,
  InvalidCredentialsException,
  TokenReuseDetectedException,
} from '../../../../application/ports';
import {
  ApiResponseHelper,
  AuthenticatedOnly,
  AuthenticatedRequest,
  CurrentActor,
  Public,
  REFRESH_TOKEN_COOKIE_NAME,
  RequestMetadata,
  RequestMetadataContext,
  RequireCookieCsrf,
} from '../../../../common/http';
import { ZodValidationPipe } from '../../../../common/http/pipes';
import {
  AuthenticatedUserSummary,
  GetCurrentUserResult,
  GetCurrentUserUseCase,
  LoginUseCase,
  LogoutAllOwnSessionsUseCase,
  LogoutCurrentSessionUseCase,
  RefreshSessionTokenUseCase,
} from '../../application';
import {
  SessionExpiredException,
  SessionRevokedException,
  UserDeactivatedException,
  UserDeletedException,
  UserNotActiveException,
  UserPendingVerificationException,
  UserSuspendedException,
} from '../../domain';
import { LoginRequestDto, LoginRequestSchema } from '../dtos/auth.http-dto';
import { AuthCookieHelper } from '../helpers/auth-cookie.helper';

export interface LoginHttpResponseData {
  readonly user: AuthenticatedUserSummary;
  readonly sessionId: string;
  readonly accessTokenExpiresAt: Date;
}

export interface RefreshHttpResponseData {
  readonly sessionId: string;
  readonly accessTokenExpiresAt: Date;
}

export interface LogoutHttpResponseData {
  readonly loggedOut: true;
}

export interface LogoutAllHttpResponseData {
  readonly revokedCount: number;
}

function shouldClearCookiesOnRefreshError(error: unknown): boolean {
  return (
    error instanceof TokenReuseDetectedException ||
    error instanceof SessionRevokedException ||
    error instanceof SessionExpiredException ||
    error instanceof InvalidCredentialsException ||
    error instanceof UserSuspendedException ||
    error instanceof UserDeactivatedException ||
    error instanceof UserPendingVerificationException ||
    error instanceof UserDeletedException ||
    error instanceof UserNotActiveException
  );
}

/**
 * HTTP Presentation Controller for authentication lifecycle endpoints under `/api/v1/auth`.
 * Strictly enforces OQ-F1 Option A (Cookie-Only Strict): never returns accessToken or
 * refreshToken in JSON response bodies.
 */
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(LoginUseCase)
    private readonly loginUseCase: LoginUseCase,
    @Inject(RefreshSessionTokenUseCase)
    private readonly refreshSessionTokenUseCase: RefreshSessionTokenUseCase,
    @Inject(LogoutCurrentSessionUseCase)
    private readonly logoutCurrentSessionUseCase: LogoutCurrentSessionUseCase,
    @Inject(LogoutAllOwnSessionsUseCase)
    private readonly logoutAllOwnSessionsUseCase: LogoutAllOwnSessionsUseCase,
    @Inject(AuthCookieHelper)
    private readonly authCookieHelper: AuthCookieHelper,
    @Optional()
    @Inject(GetCurrentUserUseCase)
    private readonly getCurrentUserUseCase?: GetCurrentUserUseCase,
  ) {}

  @AuthenticatedOnly()
  @Get('me')
  @HttpCode(HttpStatus.OK)
  public async getCurrentUser(
    @CurrentActor() actor: ActorContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<GetCurrentUserResult>> {
    this.authCookieHelper.applyNoStoreHeaders(res);

    if (!this.getCurrentUserUseCase) {
      throw new InternalServerErrorException(
        'GetCurrentUserUseCase is not configured.',
      );
    }

    const result = await this.getCurrentUserUseCase.execute({ actor });

    return ApiResponseHelper.ok<GetCurrentUserResult>(
      result,
      'Current user retrieved',
    );
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  public async login(
    @Body(new ZodValidationPipe(LoginRequestSchema)) body: LoginRequestDto,
    @RequestMetadata() meta: RequestMetadataContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<LoginHttpResponseData>> {
    this.authCookieHelper.applyNoStoreHeaders(res);

    const result = await this.loginUseCase.execute({
      email: body.email,
      password: body.password,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    this.authCookieHelper.setAuthCookies(res, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
    });

    return ApiResponseHelper.ok<LoginHttpResponseData>(
      {
        user: result.user,
        sessionId: result.sessionId,
        accessTokenExpiresAt: result.accessTokenExpiresAt,
      },
      'Login successful',
    );
  }

  @Public()
  @RequireCookieCsrf()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  public async refresh(
    @Req() req: AuthenticatedRequest,
    @RequestMetadata() meta: RequestMetadataContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<RefreshHttpResponseData>> {
    this.authCookieHelper.applyNoStoreHeaders(res);

    const rawRefreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE_NAME];
    if (
      typeof rawRefreshToken !== 'string' ||
      rawRefreshToken.trim().length === 0
    ) {
      this.authCookieHelper.clearAuthCookies(res);
      throw new InvalidCredentialsException('Invalid refresh token.');
    }

    try {
      const result = await this.refreshSessionTokenUseCase.execute({
        rawRefreshToken,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      this.authCookieHelper.setAuthCookies(res, {
        accessToken: result.accessToken,
        refreshToken: result.refreshToken,
      });

      return ApiResponseHelper.ok<RefreshHttpResponseData>(
        {
          sessionId: result.sessionId,
          accessTokenExpiresAt: result.accessTokenExpiresAt,
        },
        'Session refreshed',
      );
    } catch (error) {
      if (shouldClearCookiesOnRefreshError(error)) {
        this.authCookieHelper.clearAuthCookies(res);
      }
      throw error;
    }
  }

  @AuthenticatedOnly()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  public async logout(
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<LogoutHttpResponseData>> {
    this.authCookieHelper.applyNoStoreHeaders(res);

    await this.logoutCurrentSessionUseCase.execute({
      actor,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    this.authCookieHelper.clearAuthCookies(res);

    return ApiResponseHelper.ok<LogoutHttpResponseData>(
      { loggedOut: true },
      'Logged out successfully',
    );
  }

  @AuthenticatedOnly()
  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  public async logoutAll(
    @CurrentActor() actor: ActorContext,
    @RequestMetadata() meta: RequestMetadataContext,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ApiResponse<LogoutAllHttpResponseData>> {
    this.authCookieHelper.applyNoStoreHeaders(res);

    const result = await this.logoutAllOwnSessionsUseCase.execute({
      actor,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    this.authCookieHelper.clearAuthCookies(res);

    return ApiResponseHelper.ok<LogoutAllHttpResponseData>(
      { revokedCount: result.revokedCount },
      'All sessions revoked',
    );
  }
}
