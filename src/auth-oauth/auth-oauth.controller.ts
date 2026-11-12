import {
  Controller,
  Get,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../common/decorators/public.decorator';
import { AuthOAuthService } from './auth-oauth.service';

/**
 * Controlador OAuth.
 * Todos los endpoints son @Public (no requieren JWT previo).
 * El guard global JwtAuthGuard los salteará por la marca @Public.
 */
@Public()
@Controller('auth')
export class AuthOAuthController {
  constructor(private readonly oauthService: AuthOAuthService) {}

  // ─── Google ────────────────────────────────────────────────────────────────

  /**
   * Inicia el flujo OAuth con Google.
   * Query param opcional: magicToken (si viene de un magic link de activación).
   * GET /auth/google?magicToken=xxx
   */
  @Get('google')
  async googleLogin(
    @Query('magicToken') magicToken: string | undefined,
    @Res() res: Response,
  ) {
    let redirectUrl: string;
    try {
      redirectUrl = await this.oauthService.buildGoogleAuthUrl(magicToken);
    } catch (err) {
      if (err instanceof ServiceUnavailableException) {
        return res.status(503).json({
          success: false,
          message: (err as ServiceUnavailableException).message,
        });
      }
      throw err;
    }
    return res.redirect(redirectUrl);
  }

  /**
   * Callback de Google — recibe el código de autorización.
   * GET /auth/google/callback
   */
  @Get('google/callback')
  async googleCallback(@Req() req: Request, @Res() res: Response) {
    // Ante cualquier fallo se vuelve al frontend con un error legible, en vez de
    // dejar al usuario frente a un JSON en el dominio del API.
    const redirectTo = await this.oauthService
      .handleGoogleCallback(this.queryString(req))
      .catch(() => this.oauthService.errorRedirectUrl());

    return res.redirect(redirectTo);
  }

  // ─── Microsoft ─────────────────────────────────────────────────────────────

  /**
   * Inicia el flujo OAuth con Microsoft.
   * GET /auth/microsoft?magicToken=xxx
   */
  @Get('microsoft')
  async microsoftLogin(
    @Query('magicToken') magicToken: string | undefined,
    @Res() res: Response,
  ) {
    let redirectUrl: string;
    try {
      redirectUrl = await this.oauthService.buildMicrosoftAuthUrl(magicToken);
    } catch (err) {
      if (err instanceof ServiceUnavailableException) {
        return res.status(503).json({
          success: false,
          message: (err as ServiceUnavailableException).message,
        });
      }
      throw err;
    }
    return res.redirect(redirectUrl);
  }

  /**
   * Callback de Microsoft — recibe el código de autorización.
   * GET /auth/microsoft/callback
   */
  @Get('microsoft/callback')
  async microsoftCallback(@Req() req: Request, @Res() res: Response) {
    // Ante cualquier fallo se vuelve al frontend con un error legible, en vez de
    // dejar al usuario frente a un JSON en el dominio del API.
    const redirectTo = await this.oauthService
      .handleMicrosoftCallback(this.queryString(req))
      .catch(() => this.oauthService.errorRedirectUrl());

    return res.redirect(redirectTo);
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Query string del callback (?code=...&state=...). La URL base la pone el
   * servicio desde la configuración (GOOGLE/MICROSOFT_CALLBACK_URL), nunca desde
   * cabeceras del request (Host / X-Forwarded-Host son manipulables).
   */
  private queryString(req: Request): string {
    const i = req.originalUrl.indexOf('?');
    return i === -1 ? '' : req.originalUrl.slice(i);
  }
}
