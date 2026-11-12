import { PinRateLimiterService } from './pin-rate-limiter.service';

/** RedisService en memoria: GET + INCR + EXPIRE + DEL sobre un Map. */
class MockRedisService {
  private readonly store = new Map<string, number>();

  async get(key: string): Promise<string | null> {
    return this.store.has(key) ? String(this.store.get(key)) : null;
  }

  async incr(key: string): Promise<number> {
    const next = (this.store.get(key) ?? 0) + 1;
    this.store.set(key, next);
    return next;
  }

  async expire(): Promise<void> {
    // la expiración no se simula en tests unitarios
  }

  async del(key: string): Promise<void> {
    this.store.delete(key);
  }
}

describe('PinRateLimiterService', () => {
  let service: PinRateLimiterService;
  const IP = '192.168.1.1';
  const ACCOUNT = '1000000002';

  const fail = async (times: number, ip = IP, account = ACCOUNT) => {
    for (let i = 0; i < times; i++) await service.registerFailure(ip, account);
  };

  beforeEach(() => {
    service = new PinRateLimiterService(new MockRedisService() as any);
  });

  it('no bloquea sin fallos previos', async () => {
    expect(await service.isBlocked(IP, ACCOUNT)).toBe(false);
  });

  it('no bloquea con 4 fallos en la cuenta', async () => {
    await fail(4);
    expect(await service.isBlocked(IP, ACCOUNT)).toBe(false);
  });

  it('bloquea la cuenta al 5º fallo, aunque el intento venga de otra IP', async () => {
    await fail(5);
    expect(await service.isBlocked(IP, ACCOUNT)).toBe(true);
    expect(await service.isBlocked('10.0.0.9', ACCOUNT)).toBe(true);
  });

  it('el bloqueo de una cuenta no afecta a otras cuentas de la misma IP', async () => {
    await fail(5);
    expect(await service.isBlocked(IP, '1000000003')).toBe(false);
  });

  it('bloquea la IP tras 30 fallos repartidos entre muchas cuentas', async () => {
    for (let i = 0; i < 30; i++) await service.registerFailure(IP, `cuenta-${i}`);
    expect(await service.isBlocked(IP, 'cuenta-nueva')).toBe(true);
    expect(await service.isBlocked('10.0.0.9', 'cuenta-nueva')).toBe(false);
  });

  it('reset limpia la cuenta pero NO el contador de la IP', async () => {
    for (let i = 0; i < 30; i++) await service.registerFailure(IP, `cuenta-${i}`);
    await fail(5, '10.0.0.9');

    await service.reset(ACCOUNT);

    expect(await service.isBlocked('10.0.0.9', ACCOUNT)).toBe(false);
    expect(await service.isBlocked(IP, ACCOUNT)).toBe(true);
  });
});
