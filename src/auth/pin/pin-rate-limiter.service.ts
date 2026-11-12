import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';

const MAX_FAILURES_IP = 30; // varias personas comparten IP en obra (WiFi/NAT)
const MAX_FAILURES_ACCOUNT = 5;
const WINDOW_SECONDS = 15 * 60; // 15 minutos

const ipKey = (ip: string) => `pin:fails:ip:${ip}`;
const accountKey = (id: string) => `pin:fails:acct:${id}`;

/**
 * Bloqueo por intentos FALLIDOS de PIN (Redis, compartido entre instancias).
 * - Por cuenta: 5 fallos / 15 min → frena la fuerza bruta aunque roten IPs.
 * - Por IP: 30 fallos / 15 min → frena el barrido de muchas cuentas.
 *
 * Solo cuentan los fallos: consultar el estado del PIN o iniciar sesión bien
 * no consume intentos, y un login correcto solo limpia el contador de ESA
 * cuenta (no el de la IP, para que no sirva de "reinicio" a un atacante).
 */
@Injectable()
export class PinRateLimiterService {
  private readonly logger = new Logger(PinRateLimiterService.name);

  constructor(private readonly redis: RedisService) {}

  /** true si la IP o la cuenta superaron el máximo de fallos en la ventana. */
  async isBlocked(ip: string, identificationNumber: string): Promise<boolean> {
    const [ipFails, accountFails] = await Promise.all([
      this.redis.get(ipKey(ip)),
      this.redis.get(accountKey(identificationNumber)),
    ]);
    return (
      Number(ipFails ?? 0) >= MAX_FAILURES_IP ||
      Number(accountFails ?? 0) >= MAX_FAILURES_ACCOUNT
    );
  }

  /** Registra un intento fallido contra la IP y la cuenta. */
  async registerFailure(ip: string, identificationNumber: string): Promise<void> {
    const [ipFails, accountFails] = await Promise.all([
      this.bump(ipKey(ip)),
      this.bump(accountKey(identificationNumber)),
    ]);
    if (accountFails === MAX_FAILURES_ACCOUNT || ipFails === MAX_FAILURES_IP) {
      this.logger.warn(`[PIN] Bloqueo temporal por intentos fallidos (ip ${ip})`);
    }
  }

  /** Limpia el contador de la cuenta tras un inicio de sesión correcto. */
  async reset(identificationNumber: string): Promise<void> {
    await this.redis.del(accountKey(identificationNumber));
  }

  private async bump(key: string): Promise<number> {
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, WINDOW_SECONDS);
    return count;
  }
}
