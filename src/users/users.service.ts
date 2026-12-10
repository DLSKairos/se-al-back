import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { hashToken, randomToken } from '../common/utils/token.util';
import { LIST_LIMITS } from '../common/list-limits';

/** Vigencia del código de activación de primer acceso (Fix C2). */
const ACTIVATION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 días

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /**
   * Invalida el cache de estado de auth de un usuario para que los cambios de
   * rol / desactivación surtan efecto inmediato en JwtStrategy (Fix M1).
   */
  private async invalidateAuthState(userId: string): Promise<void> {
    await this.redis.del(`user:auth-state:${userId}`);
  }

  /**
   * Fix seguridad C2: genera un código de activación de un solo uso para el
   * primer acceso (PIN/biométrico). Devuelve el código en claro (para que el
   * admin lo comparta por un canal fuera de banda) y persiste solo su hash.
   */
  async issueActivationCode(
    userId: string,
    requester: Requester,
  ): Promise<{ activation_code: string; expires_at: Date }> {
    await this.assertCanManage(userId, requester);

    const code = randomToken(24);
    const expiresAt = new Date(Date.now() + ACTIVATION_TTL_MS);

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        activation_code_hash: hashToken(code),
        activation_expires_at: expiresAt,
      },
    });

    return { activation_code: code, expires_at: expiresAt };
  }

  // ─── Consultas ─────────────────────────────────────────────────────────────

  async findAll(orgId: string) {
    // Incluye inactivos (el panel los muestra con su estado y permite
    // reactivarlos; la cédula es única, así que no se pueden volver a crear).
    return this.prisma.user.findMany({
      where: { org_id: orgId },
      select: {
        id: true,
        org_id: true,
        name: true,
        identification_number: true,
        job_title: true,
        role: true,
        is_active: true,
        pin_enabled: true,
        work_location_id: true,
        created_at: true,
        work_location: true,
        // pin_hash excluido intencionalmente (Fix #2)
        // push_subscription excluido: contiene datos del dispositivo (Fix #2)
      },
      orderBy: [{ is_active: 'desc' }, { name: 'asc' }],
      take: LIST_LIMITS.USERS,
    });
  }

  async findOne(id: string, orgId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, org_id: orgId },
      select: {
        id: true,
        org_id: true,
        name: true,
        identification_number: true,
        job_title: true,
        role: true,
        is_active: true,
        pin_enabled: true,
        work_location_id: true,
        created_at: true,
        work_location: true,
        webauthn_credentials: {
          select: {
            id: true,
            credential_id: true,
            authenticator_type: true,
            registered_at: true,
          },
        },
        // pin_hash y push_subscription excluidos intencionalmente (Fix #2)
      },
    });

    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }

    return user;
  }

  // ─── Mutaciones ────────────────────────────────────────────────────────────

  /**
   * Reglas de asignación de rol (Fix seguridad C1):
   * - SUPER_ADMIN nunca puede asignarse desde la API de gestión.
   * - Solo un SUPER_ADMIN puede otorgar el rol ADMIN a otro usuario.
   * `requesterRole` es el rol del usuario autenticado que ejecuta la acción.
   */
  private assertCanAssignRole(role: UserRole | undefined, requesterRole: string) {
    if (role === undefined) return;

    if (role === UserRole.SUPER_ADMIN) {
      throw new ForbiddenException(
        'No es posible asignar el rol SUPER_ADMIN desde este endpoint',
      );
    }

    if (role === UserRole.ADMIN && requesterRole !== UserRole.SUPER_ADMIN) {
      throw new ForbiddenException(
        'Solo un SUPER_ADMIN puede otorgar el rol ADMIN',
      );
    }
  }

  async create(orgId: string, dto: CreateUserDto, requesterRole: string) {
    // Validar unicidad del número de identificación
    const existing = await this.prisma.user.findUnique({
      where: { identification_number: dto.identification_number },
    });

    if (existing) {
      throw new ConflictException(
        `Ya existe un usuario con el número de identificación ${dto.identification_number}`,
      );
    }

    // Validar que el rol sea válido y permitido para el solicitante
    if (dto.role && !Object.values(UserRole).includes(dto.role as UserRole)) {
      throw new BadRequestException(`Rol inválido: ${dto.role}`);
    }
    this.assertCanAssignRole(dto.role as UserRole | undefined, requesterRole);
    await this.assertWorkLocationInOrg(dto.work_location_id, orgId);

    // Fix seguridad C2: se emite un código de activación de un solo uso para el
    // primer acceso, que el admin debe entregar al trabajador por un canal
    // fuera de banda. El código en claro se devuelve UNA sola vez.
    const activationCode = randomToken(24);
    const activationExpiresAt = new Date(Date.now() + ACTIVATION_TTL_MS);

    const user = await this.prisma.user.create({
      data: {
        org_id: orgId,
        name: dto.name,
        identification_number: dto.identification_number,
        job_title: dto.job_title || 'Sin cargo',
        role: (dto.role as UserRole) ?? UserRole.OPERATOR,
        work_location_id: dto.work_location_id || null,
        activation_code_hash: hashToken(activationCode),
        activation_expires_at: activationExpiresAt,
      },
      include: { work_location: true },
    });

    return {
      ...this.stripSecrets(user),
      activation_code: activationCode,
      activation_expires_at: activationExpiresAt,
    };
  }

  async update(id: string, dto: UpdateUserDto, requester: Requester) {
    const orgId = requester.orgId;
    const target = await this.assertCanManage(id, requester);

    // Fix seguridad C1: impedir escalada de privilegios vía cambio de rol.
    // Solo se evalúa si el rol realmente cambia (el panel envía siempre el rol),
    // y el rol de un SUPER_ADMIN nunca se modifica desde esta API.
    const newRole =
      dto.role !== undefined &&
      dto.role !== target.role &&
      target.role !== UserRole.SUPER_ADMIN
        ? (dto.role as UserRole)
        : undefined;
    this.assertCanAssignRole(newRole, requester.role);
    if (newRole && id === requester.sub) {
      throw new ForbiddenException('No puedes cambiar tu propio rol');
    }
    if (dto.work_location_id) {
      await this.assertWorkLocationInOrg(dto.work_location_id, orgId);
    }

    // Si cambia el número de identificación, verificar unicidad
    if (dto.identification_number) {
      const conflict = await this.prisma.user.findFirst({
        where: {
          identification_number: dto.identification_number,
          NOT: { id },
        },
      });
      if (conflict) {
        throw new ConflictException(
          `Ya existe otro usuario con el número de identificación ${dto.identification_number}`,
        );
      }
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: {
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.identification_number !== undefined && {
          identification_number: dto.identification_number,
        }),
        ...(dto.job_title !== undefined && { job_title: dto.job_title }),
        ...(newRole && { role: newRole }),
        ...(dto.work_location_id !== undefined && {
          work_location_id: dto.work_location_id || null,
        }),
      },
      include: { work_location: true },
    });

    // Fix M1: propagar cambios de rol de inmediato invalidando el cache de auth.
    await this.invalidateAuthState(id);
    return this.stripSecrets(updated);
  }

  async setPinEnabled(
    id: string,
    requester: Requester,
    enabled: boolean,
  ): Promise<void> {
    await this.assertCanManage(id, requester);

    await this.prisma.user.update({
      where: { id },
      data: {
        pin_enabled: enabled,
        // Al deshabilitar, limpiar el hash por seguridad
        ...(enabled === false && { pin_hash: null }),
      },
    });
  }

  async softDelete(id: string, requester: Requester): Promise<void> {
    if (id === requester.sub) {
      throw new ForbiddenException('No puedes desactivar tu propia cuenta');
    }
    await this.assertCanManage(id, requester);

    await this.prisma.user.update({
      where: { id },
      data: { is_active: false },
    });

    // Fix M1: revocar el acceso de inmediato (no esperar al TTL del JWT).
    await this.invalidateAuthState(id);
  }

  /** Reactiva un usuario desactivado, respetando el límite de usuarios del plan. */
  async reactivate(id: string, requester: Requester): Promise<void> {
    await this.assertCanManage(id, requester);

    if (requester.role !== UserRole.SUPER_ADMIN) {
      const [config, active] = await Promise.all([
        this.prisma.orgConfig.findUnique({
          where: { org_id: requester.orgId },
          select: { max_users: true, plan: true },
        }),
        this.prisma.user.count({
          where: { org_id: requester.orgId, is_active: true },
        }),
      ]);
      if (config && active >= config.max_users) {
        throw new ForbiddenException(
          `Llegaste al límite de usuarios de tu plan ${config.plan} (máximo ${config.max_users}). Contacta a Kairos para ampliarlo.`,
        );
      }
    }

    await this.prisma.user.update({ where: { id }, data: { is_active: true } });
    await this.invalidateAuthState(id);
  }

  async listWebAuthnCredentials(userId: string, requester: Requester) {
    await this.assertCanManage(userId, requester);

    return this.prisma.webAuthnCredential.findMany({
      where: { user_id: userId },
      select: {
        id: true,
        credential_id: true,
        authenticator_type: true,
        registered_at: true,
      },
      orderBy: { registered_at: 'desc' },
    });
  }

  async revokeWebAuthnCredential(
    userId: string,
    credentialId: string,
    requester: Requester,
  ): Promise<void> {
    await this.assertCanManage(userId, requester);

    const credential = await this.prisma.webAuthnCredential.findFirst({
      where: { id: credentialId, user_id: userId },
    });

    if (!credential) {
      throw new NotFoundException('Credencial WebAuthn no encontrada');
    }

    await this.prisma.webAuthnCredential.delete({
      where: { id: credentialId },
    });
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * Jerarquía de gestión de cuentas (evita escalada de privilegios y toma de
   * cuentas dentro de la organización):
   * - SUPER_ADMIN gestiona a cualquiera de su org.
   * - Cada usuario puede gestionarse a sí mismo.
   * - ADMIN solo gestiona OPERATORs (nunca a otros ADMIN ni al SUPER_ADMIN).
   * - OPERATOR no gestiona a nadie más.
   */
  async assertCanManage(targetId: string, requester: Requester) {
    const target = await this.prisma.user.findFirst({
      where: { id: targetId, org_id: requester.orgId },
      select: { id: true, role: true },
    });

    if (!target) {
      throw new NotFoundException('Usuario no encontrado');
    }

    const allowed =
      requester.role === UserRole.SUPER_ADMIN ||
      target.id === requester.sub ||
      (requester.role === UserRole.ADMIN && target.role === UserRole.OPERATOR);

    if (!allowed) {
      throw new ForbiddenException(
        'No tienes permiso para gestionar esta cuenta',
      );
    }

    return target;
  }

  private async assertWorkLocationInOrg(
    workLocationId: string | undefined,
    orgId: string,
  ): Promise<void> {
    if (!workLocationId) return;
    const loc = await this.prisma.workLocation.findFirst({
      where: { id: workLocationId, org_id: orgId },
      select: { id: true },
    });
    if (!loc) {
      throw new BadRequestException(
        'La ubicación de trabajo no pertenece a la organización',
      );
    }
  }

  /** Quita de la respuesta los campos que nunca deben salir de la API. */
  private stripSecrets<T extends Record<string, unknown>>(user: T) {
    const {
      pin_hash: _p,
      activation_code_hash: _a,
      oauth_access_token: _t,
      oauth_refresh_token: _r,
      ...safe
    } = user;
    return safe;
  }
}

/** Datos mínimos del usuario autenticado que ejecuta la acción. */
export interface Requester {
  sub: string;
  orgId: string;
  role: string;
}
