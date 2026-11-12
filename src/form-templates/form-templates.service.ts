import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

/**
 * ¿Un OPERATOR con este cargo puede ver/llenar la plantilla?
 * target_job_titles vacío → visible para todos los cargos.
 */
export function isTemplateForJobTitle(
  targetJobTitles: string[],
  jobTitle: string | undefined,
): boolean {
  if (targetJobTitles.length === 0) return true;
  const normalized = (jobTitle ?? '').toLowerCase().trim();
  return targetJobTitles.some((t) => t.toLowerCase().trim() === normalized);
}
import { FormTemplateStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { CACHE_TTL, cacheKeys } from '../common/cache-keys';
import { ensureUniqueKeys, normalizeOptions } from '../common/utils/form-keys.util';
import { CreateFormTemplateDto } from './dto/create-form-template.dto';
import { UpdateFormTemplateDto } from './dto/update-form-template.dto';
import { LIST_LIMITS } from '../common/list-limits';

@Injectable()
export class FormTemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** Invalida la caché de plantillas activas de la org (llamar tras cualquier mutación). */
  async invalidateCache(orgId: string): Promise<void> {
    await this.redis.safeDel(cacheKeys.activeTemplates(orgId));
  }

  // ─── Consultas ─────────────────────────────────────────────────────────────

  /**
   * Retorna templates ACTIVOS aplicando filtro por cargo cuando el usuario
   * es OPERATOR.
   *
   * Reglas:
   * - SUPER_ADMIN / ADMIN → ven todos los templates activos.
   * - OPERATOR con target_job_titles vacío → template visible para todos.
   * - OPERATOR con target_job_titles no vacío → solo si su job_title está
   *   en el array (comparación case-insensitive).
   */
  async findActive(orgId: string, userRole: string, userJobTitle: string) {
    // Se cachea el listado completo de la org; el filtro por cargo se aplica después
    const templates = await this.redis.remember(
      cacheKeys.activeTemplates(orgId),
      CACHE_TTL.CATALOG,
      () =>
        this.prisma.formTemplate.findMany({
          where: { org_id: orgId, status: FormTemplateStatus.ACTIVE },
          include: {
            category: true,
            fields: { orderBy: { order: 'asc' } },
          },
          orderBy: { name: 'asc' },
        }),
    );

    if (userRole === 'OPERATOR') {
      return templates.filter((t) =>
        isTemplateForJobTitle(t.target_job_titles, userJobTitle),
      );
    }

    return templates;
  }

  async findAllAdmin(orgId: string) {
    const templates = await this.prisma.formTemplate.findMany({
      where: { org_id: orgId },
      include: {
        category: true,
        fields: { orderBy: { order: 'asc' } },
        _count: { select: { submissions: true } },
      },
      orderBy: { updated_at: 'desc' },
      take: LIST_LIMITS.CATALOG,
    });

    return templates;
  }

  /**
   * Detalle de una plantilla. Un OPERATOR solo accede a plantillas ACTIVAS
   * dirigidas a su cargo, y nunca recibe la configuración de notificaciones
   * (contiene correos de destinatarios).
   */
  async findOne(id: string, orgId: string, userRole?: string, userJobTitle?: string) {
    const isOperator = userRole === 'OPERATOR';

    const template = await this.prisma.formTemplate.findFirst({
      where: {
        id,
        org_id: orgId,
        ...(isOperator && { status: FormTemplateStatus.ACTIVE }),
      },
      include: {
        category: true,
        fields: { orderBy: { order: 'asc' } },
        notifications: !isOperator,
        creator: {
          select: { id: true, name: true },
        },
      },
    });

    if (
      !template ||
      (isOperator && !isTemplateForJobTitle(template.target_job_titles, userJobTitle))
    ) {
      throw new NotFoundException('Plantilla de formulario no encontrada');
    }

    return template;
  }

  // ─── Mutaciones ────────────────────────────────────────────────────────────

  async create(
    orgId: string,
    createdBy: string,
    dto: CreateFormTemplateDto,
  ) {
    await this.assertCategoryInOrg(dto.category_id, orgId);

    const created = await this.prisma.$transaction(async (tx) => {
      const template = await tx.formTemplate.create({
        data: {
          org_id: orgId,
          created_by: createdBy,
          name: dto.name,
          description: dto.description ?? null,
          icon: dto.icon ?? null,
          category_id: dto.category_id,
          data_frequency: dto.data_frequency ?? 'ONCE',
          signature_frequency: dto.signature_frequency ?? 'NONE',
          export_pdf: dto.export_pdf ?? true,
          export_excel: dto.export_excel ?? false,
          target_job_titles: dto.target_job_titles ?? [],
          status: FormTemplateStatus.DRAFT,
          columns: dto.columns ?? 1,
          source_file_url: dto.source_file_url ?? null,
          sections: dto.sections ?? undefined,
        },
      });

      if (dto.fields?.length) {
        const uniqueFields = ensureUniqueKeys(dto.fields);
        await tx.formField.createMany({
          data: uniqueFields.map((f, i) => ({
            template_id: template.id,
            order: i,
            label: f.label,
            key: f.key,
            type: f.type ?? 'TEXT',
            required: f.required ?? true,
            options: normalizeOptions(f.options) ?? Prisma.JsonNull,
            section: f.section ?? null,
            placeholder: f.placeholder ?? null,
            help_text: f.helpText ?? null,
          })),
        });
      }

      if (dto.save_as_blueprint && dto.blueprint_name) {
        await tx.formBlueprint.create({
          data: {
            name: dto.blueprint_name,
            category: dto.category_name ?? 'General',
            org_id: orgId,
            is_global: false,
            fields: dto.fields ?? [],
          },
        });
      }

      return tx.formTemplate.findUnique({
        where: { id: template.id },
        include: {
          fields: { orderBy: { order: 'asc' } },
          category: true,
          notifications: true,
        },
      });
    });
    await this.invalidateCache(orgId);
    return created;
  }

  async update(id: string, orgId: string, dto: UpdateFormTemplateDto) {
    await this.assertExists(id, orgId);
    if (dto.category_id !== undefined) {
      await this.assertCategoryInOrg(dto.category_id, orgId);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const template = await tx.formTemplate.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name }),
          ...(dto.description !== undefined && { description: dto.description }),
          ...(dto.icon !== undefined && { icon: dto.icon }),
          ...(dto.category_id !== undefined && { category_id: dto.category_id }),
          ...(dto.data_frequency !== undefined && {
            data_frequency: dto.data_frequency,
          }),
          ...(dto.signature_frequency !== undefined && {
            signature_frequency: dto.signature_frequency,
          }),
          ...(dto.export_pdf !== undefined && { export_pdf: dto.export_pdf }),
          ...(dto.export_excel !== undefined && {
            export_excel: dto.export_excel,
          }),
          ...(dto.target_job_titles !== undefined && {
            target_job_titles: dto.target_job_titles,
          }),
          ...(dto.columns !== undefined && { columns: dto.columns }),
          ...(dto.source_file_url !== undefined && {
            source_file_url: dto.source_file_url,
          }),
          ...(dto.sections !== undefined && { sections: dto.sections }),
          // El status NO se puede cambiar aquí — usar changeStatus()
        },
      });

      if (dto.fields !== undefined) {
        const uniqueFields = ensureUniqueKeys(dto.fields);

        // Campos que ya existen en BD para este template
        const existingFields = await tx.formField.findMany({
          where: { template_id: id },
          select: { id: true },
        });
        const existingIds = existingFields.map((f) => f.id);

        // IDs que vienen del frontend y que pertenecen a ESTA plantilla.
        // Un ID ajeno (de otra plantilla u otra organización) se trata como
        // campo nuevo: nunca se actualiza un campo que no es de esta plantilla.
        const incomingIds = uniqueFields
          .map((f) => f.id as string | undefined)
          .filter((fid): fid is string => !!fid && existingIds.includes(fid));

        // IDs a eliminar = los que ya existían y no vienen en el payload
        const toDeleteIds = existingIds.filter((eid) => !incomingIds.includes(eid));

        if (toDeleteIds.length > 0) {
          // Solo borrar los que no tienen valores en submissions (FK sin cascade)
          const referencedIds = (
            await tx.formSubmissionValue.findMany({
              where: { field_id: { in: toDeleteIds } },
              select: { field_id: true },
              distinct: ['field_id'],
            })
          ).map((v) => v.field_id);

          const safeToDelete = toDeleteIds.filter((did) => !referencedIds.includes(did));
          if (safeToDelete.length > 0) {
            await tx.formField.deleteMany({ where: { id: { in: safeToDelete } } });
          }
        }

        // Upsert cada campo preservando su ID (evita romper FK de submissions)
        for (const [i, f] of uniqueFields.entries()) {
          const fieldData = {
            order: i,
            label: f.label,
            key: f.key,
            type: f.type ?? 'TEXT',
            required: f.required ?? true,
            options: normalizeOptions(f.options) ?? Prisma.JsonNull,
            section: f.section ?? null,
            placeholder: f.placeholder ?? null,
            help_text: f.helpText ?? null,
          };

          if (f.id && incomingIds.includes(f.id)) {
            await tx.formField.update({
              where: { id: f.id },
              data: fieldData,
            });
          } else {
            await tx.formField.create({
              data: { template_id: template.id, ...fieldData },
            });
          }
        }
      }

      return tx.formTemplate.findUnique({
        where: { id: template.id },
        include: { category: true, fields: { orderBy: { order: 'asc' } } },
      });
    });
    await this.invalidateCache(orgId);
    return updated;
  }

  async changeStatus(
    id: string,
    orgId: string,
    newStatus: FormTemplateStatus,
  ) {
    const template = await this.assertExists(id, orgId);
    const current = template.status;

    // Validar transiciones permitidas
    const isAllowed =
      (current === FormTemplateStatus.DRAFT &&
        newStatus === FormTemplateStatus.ACTIVE) ||
      (current === FormTemplateStatus.ACTIVE &&
        newStatus === FormTemplateStatus.ARCHIVED) ||
      (current === FormTemplateStatus.ARCHIVED &&
        newStatus === FormTemplateStatus.ACTIVE);

    if (!isAllowed) {
      throw new BadRequestException(
        `Transición de estado no permitida: ${current} → ${newStatus}`,
      );
    }

    // ACTIVE → ARCHIVED: verificar que no haya submissions en estado DRAFT
    if (
      current === FormTemplateStatus.ACTIVE &&
      newStatus === FormTemplateStatus.ARCHIVED
    ) {
      const openSubmissions = await this.prisma.formSubmission.count({
        where: { template_id: id, org_id: orgId, status: 'DRAFT' },
      });

      if (openSubmissions > 0) {
        throw new BadRequestException(
          `No se puede archivar el formulario: tiene ${openSubmissions} envíos en borrador pendientes`,
        );
      }
    }

    const result = await this.prisma.formTemplate.update({
      where: { id },
      data: { status: newStatus },
    });
    await this.invalidateCache(orgId);
    return result;
  }

  async remove(id: string, orgId: string): Promise<void> {
    const template = await this.assertExists(id, orgId);

    if (template.status !== FormTemplateStatus.DRAFT) {
      throw new BadRequestException(
        'Solo se pueden eliminar formularios en estado borrador. Archiva el formulario si ya fue publicado.',
      );
    }

    await this.prisma.formTemplate.delete({ where: { id } });
    await this.invalidateCache(orgId);
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async assertCategoryInOrg(categoryId: string, orgId: string) {
    const category = await this.prisma.formCategory.findFirst({
      where: { id: categoryId, org_id: orgId },
      select: { id: true },
    });
    if (!category) {
      throw new BadRequestException(
        'La categoría no existe o no pertenece a la organización',
      );
    }
  }

  private async assertExists(id: string, orgId: string) {
    const template = await this.prisma.formTemplate.findFirst({
      where: { id, org_id: orgId },
    });

    if (!template) {
      throw new NotFoundException('Plantilla de formulario no encontrada');
    }

    return template;
  }
}
