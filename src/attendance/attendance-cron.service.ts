import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DateTime } from 'luxon';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { AttendanceService } from './attendance.service';

const CRON_LOCK_TTL = 23 * 3600; // menos de 24 h: no debe bloquear la ejecución del día siguiente

@Injectable()
export class AttendanceCronService {
  private readonly logger = new Logger(AttendanceCronService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly attendanceService: AttendanceService,
  ) {}

  /**
   * Ejecuta a la 01:00 (Colombia) para cerrar jornadas sin salida registrada
   * del día anterior. El lock de Redis garantiza ejecución única en instancias paralelas.
   */
  @Cron('0 1 * * *', { timeZone: 'America/Bogota' })
  async autoCloseShifts(): Promise<void> {
    // A la 01:00 "hoy" ya es el día nuevo: las jornadas a cerrar son las de ayer.
    const yesterday = DateTime.now()
      .setZone('America/Bogota')
      .minus({ days: 1 })
      .toISODate()!;

    // Lock por fecha: solo una instancia ejecuta el cierre de cada día
    const acquired = await this.redis.tryLock(
      `cron:attendance:autoclose:${yesterday}`,
      CRON_LOCK_TTL,
    );

    if (!acquired) {
      this.logger.log('[Cron] Cierre automático ya ejecutado hoy — omitiendo');
      return;
    }

    this.logger.log('[Cron] Iniciando cierre automático de jornadas...');

    try {
      // Obtener todas las organizaciones con asistencia habilitada
      const orgsWithAttendance = await this.prisma.attendanceConfig.findMany({
        where: { is_enabled: true },
        select: { org_id: true },
      });

      let totalClosed = 0;

      for (const { org_id } of orgsWithAttendance) {
        try {
          const closed = await this.attendanceService.closeDay(org_id, yesterday);
          totalClosed += closed;

          if (closed > 0) {
            this.logger.log(
              `[Cron] Org ${org_id}: ${closed} jornadas cerradas automáticamente`,
            );
          }
        } catch (err) {
          this.logger.error(
            `[Cron] Error procesando org ${org_id}: ${(err as Error).message}`,
          );
        }
      }

      this.logger.log(
        `[Cron] Cierre automático finalizado. Total: ${totalClosed} jornadas cerradas en ${orgsWithAttendance.length} organizaciones`,
      );
    } catch (err) {
      this.logger.error(
        `[Cron] Error crítico en cierre automático: ${(err as Error).message}`,
      );
    }
  }
}
