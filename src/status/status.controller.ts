import { Controller, Get, Req, ServiceUnavailableException, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { StatusService } from './status.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { JwtPayload } from '../auth/dto/jwt-payload.dto';

@Controller('status')
@UseGuards(JwtAuthGuard)
export class StatusController {
  constructor(private readonly statusService: StatusService) {}

  /**
   * Health check liviano para Render (no toca la BD: si la BD tarda, Render no
   * reinicia el servicio por error). `ip` es la IP del propio solicitante tal
   * como la ve la app: sirve para comprobar TRUST_PROXY_HOPS tras desplegar.
   */
  @Public()
  @Get('health')
  health(@Req() req: Request) {
    // TEMPORAL (diagnóstico TRUST_PROXY_HOPS en Render): quitar tras ajustar.
    // Solo devuelve las cabeceras de la propia petición del solicitante.
    const h = req.headers;
    return {
      status: 'ok',
      ip: req.ip,
      socket: req.socket.remoteAddress,
      hops: process.env.TRUST_PROXY_HOPS ?? null,
      xff: h['x-forwarded-for'] ?? null,
      cf: h['cf-connecting-ip'] ?? null,
      tci: h['true-client-ip'] ?? null,
      xri: h['x-real-ip'] ?? null,
    };
  }

  /**
   * Ping para UptimeRobot (cada 10 min): mantiene despierto el servicio gratuito
   * de Render y comprueba que la base de datos y Redis responden. Si alguno
   * falla responde 503, así UptimeRobot avisa de la caída.
   */
  @Public()
  @Get('ping')
  ping() {
    return this.statusService.ping().catch(() => {
      throw new ServiceUnavailableException('Base de datos o Redis no disponible');
    });
  }

  /**
   * Retorna el contexto mínimo del usuario autenticado.
   * Diseñado para responder en < 300ms.
   * Cache Redis TTL 60s.
   */
  @Get('user-context')
  getUserContext(@CurrentUser() user: JwtPayload) {
    return this.statusService.getUserContext(user.sub);
  }
}
