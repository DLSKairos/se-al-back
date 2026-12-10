import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { validateMagicBytes } from '../common/utils/magic-bytes.util';
import Anthropic from '@anthropic-ai/sdk';
import { DateTime } from 'luxon';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const pdfParse = require('pdf-parse');
import * as mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import { FileStorageService } from './file-storage.service';
import { PrismaService } from '../prisma/prisma.service';
import { mapAiTypeToDB } from './field-type.map';
import {
  EXTRACT_SYSTEM_PROMPT,
  EXTRACT_USER_PROMPT,
  GENERATE_SYSTEM_PROMPT,
  GENERATE_USER_PROMPT,
  ASSIST_SYSTEM_PROMPT,
} from './ai-prompts.constants';
import { GenerateFromDescriptionDto } from './dto/generate-from-description.dto';
import { AiAssistDto } from './dto/ai-assist.dto';

const TZ = 'America/Bogota';
/** Días que se conserva el historial del chat Señal IA. */
const CHAT_HISTORY_DAYS = 30;
/** Mensajes previos que se envían a la IA como contexto (no todo el historial). */
const CHAT_CONTEXT_MESSAGES = 10;

@Injectable()
export class FormAiService {
  private readonly logger = new Logger(FormAiService.name);
  private readonly anthropic: Anthropic;

  constructor(
    private readonly fileStorage: FileStorageService,
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    this.anthropic = new Anthropic({
      apiKey: this.config.getOrThrow<string>('ANTHROPIC_API_KEY'),
    });
  }

  // ─── Extracción desde archivo ──────────────────────────────────────────────

  async extractFromFile(file: Express.Multer.File) {
    // Validar magic bytes (Fix #9)
    validateMagicBytes(file.buffer, file.mimetype);

    let sourceFileUrl = '';

    try {
      sourceFileUrl = await this.fileStorage.upload(
        file.buffer,
        file.originalname,
        file.mimetype,
      );
    } catch {
      // Si falla el upload, continuamos sin URL
    }

    try {
      const text = await this.extractText(file);
      if (!text.trim()) throw new Error('Documento vacío');
      this.logger.debug(`Texto extraído: ${text.length} chars`);

      // Fix L2: neutralizar intentos del documento de cerrar el bloque de datos
      // e inyectar instrucciones fuera de los delimitadores.
      const sanitized = text
        .slice(0, 15000)
        .replace(/<<<\s*DOCUMENTO_(INICIO|FIN)\s*>>>/gi, '[marca removida]');
      const userPrompt = EXTRACT_USER_PROMPT.replace('{TEXTO_DEL_DOCUMENTO}', sanitized);

      this.logger.debug('Llamando a Claude para extracción...');
      const response = await this.anthropic.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 8096,
        system: EXTRACT_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: userPrompt }],
      });

      const raw = (response.content[0] as { text: string }).text.trim();
      const jsonStr = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      const parsed = JSON.parse(jsonStr);
      const fields = (parsed.fields ?? []).map((f: any) => ({
        ...f,
        type: mapAiTypeToDB(f.type),
        options: f.options ?? null,
      }));

      return {
        fields,
        source_filename: file.originalname,
        source_file_url: sourceFileUrl,
        aiError: false,
      };
    } catch (err) {
      this.logger.error(`Error en extractFromFile: ${(err as Error).message}`);
      return {
        fields: [],
        source_filename: file.originalname,
        source_file_url: sourceFileUrl,
        aiError: true,
      };
    }
  }

  // ─── Generación desde descripción ─────────────────────────────────────────

  async generateFromDescription(dto: GenerateFromDescriptionDto) {
    try {
      const userPrompt = GENERATE_USER_PROMPT
        .replace('{DESCRIPCION}', dto.description)
        .replace('{COLUMNAS}', String(dto.columns))
        .replace('{OBSERVACIONES_POR_SECCION}', String(dto.observationsPerSection));

      const response = await this.anthropic.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 8096,
        system: GENERATE_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: userPrompt }],
      });

      const raw = (response.content[0] as { text: string }).text.trim();
      const jsonStr = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      const parsed = JSON.parse(jsonStr);

      const sections = (parsed.sections ?? []).map((sec: any) => ({
        id: crypto.randomUUID(),
        name: sec.name ?? 'General',
        hasObservations: sec.hasObservations ?? false,
        fields: (sec.fields ?? []).map((f: any) => ({
          id: crypto.randomUUID(),
          label: f.label,
          key: f.key,
          type: mapAiTypeToDB(f.type),
          required: f.required ?? false,
          options: f.options ?? undefined,
          placeholder: f.placeholder ?? undefined,
        })),
      }));

      return { name: parsed.name ?? dto.description.slice(0, 60), sections, aiError: false };
    } catch {
      return {
        name: dto.description.slice(0, 60),
        sections: [{ id: crypto.randomUUID(), name: 'General', hasObservations: false, fields: [] }],
        aiError: true,
      };
    }
  }

  // ─── Asistente del editor ──────────────────────────────────────────────────

  async assist(dto: AiAssistDto) {
    try {
      const contextJson = JSON.stringify(dto.currentSections, null, 2).slice(0, 8000);
      const userPrompt = `Estado actual del formulario:\n${contextJson}\n\nSolicitud del usuario: ${dto.message}`;

      const response = await this.anthropic.messages.create({
        model: 'claude-haiku-4-5',
        max_tokens: 2048,
        system: ASSIST_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: userPrompt }],
      });

      const raw = (response.content[0] as { text: string }).text.trim();
      const jsonStr = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      return JSON.parse(jsonStr);
    } catch {
      return {
        action: 'none',
        payload: null,
        aiError: true,
        message: 'No pude procesar tu solicitud. Intenta de nuevo.',
      };
    }
  }

  // ─── Admin Chat ───────────────────────────────────────────────────────────

  async adminChat(orgId: string, userId: string, message: string) {
    try {
      const cutoff = DateTime.now().minus({ days: CHAT_HISTORY_DAYS }).toJSDate();
      const [context, recent] = await Promise.all([
        this.buildAdminChatContext(orgId),
        // Solo los últimos mensajes van a la IA; el historial completo queda en BD.
        this.prisma.adminChatMessage.findMany({
          where: { org_id: orgId, user_id: userId, created_at: { gte: cutoff } },
          orderBy: { created_at: 'desc' },
          take: CHAT_CONTEXT_MESSAGES,
          select: { role: true, content: true },
        }),
      ]);

      const history = recent.reverse() as Array<{ role: 'user' | 'assistant'; content: string }>;
      // La API exige que la conversación empiece con un mensaje del usuario.
      while (history.length && history[0].role !== 'user') history.shift();

      const response = await this.anthropic.messages.create({
        model: 'claude-sonnet-4-6',
        max_tokens: 1024,
        system: context,
        messages: [...history, { role: 'user', content: message }],
      });
      const text = (response.content[0] as { text: string }).text;

      await this.prisma.$transaction([
        this.prisma.adminChatMessage.create({
          data: { org_id: orgId, user_id: userId, role: 'user', content: message },
        }),
        this.prisma.adminChatMessage.create({
          data: { org_id: orgId, user_id: userId, role: 'assistant', content: text },
        }),
        // Retención: se borra lo que tenga más de 30 días.
        this.prisma.adminChatMessage.deleteMany({
          where: { user_id: userId, created_at: { lt: cutoff } },
        }),
      ]);

      return { response: text };
    } catch (err) {
      this.logger.error(`Error en adminChat: ${(err as Error).message}`);
      return {
        response:
          'Lo siento, ocurrió un error al procesar tu pregunta. Por favor intenta de nuevo.',
      };
    }
  }

  /** Historial del chat del admin (últimos 30 días), del más antiguo al más reciente. */
  async getAdminChatHistory(orgId: string, userId: string) {
    const cutoff = DateTime.now().minus({ days: CHAT_HISTORY_DAYS }).toJSDate();
    const rows = await this.prisma.adminChatMessage.findMany({
      where: { org_id: orgId, user_id: userId, created_at: { gte: cutoff } },
      orderBy: { created_at: 'desc' },
      take: 200,
      select: { role: true, content: true, created_at: true },
    });
    return rows.reverse();
  }

  /**
   * Prompt de sistema con la fecha actual (Colombia) y los datos de la org:
   * totales, actividad de hoy y de los últimos 7 días.
   */
  private async buildAdminChatContext(orgId: string): Promise<string> {
    const now = DateTime.now().setZone(TZ).setLocale('es');
    const today = now.startOf('day');
    const weekStart = today.minus({ days: 6 });
    const hhmm = (d: Date) => DateTime.fromJSDate(d).setZone(TZ).toFormat('HH:mm');

    const [
      totalUsers,
      activeUsers,
      statusCounts,
      activeTemplates,
      todaySubmissions,
      weekSubmissions,
      todayAttendance,
      weekAttendance,
    ] = await Promise.all([
      this.prisma.user.count({ where: { org_id: orgId } }),
      this.prisma.user.count({ where: { org_id: orgId, is_active: true } }),
      this.prisma.formSubmission.groupBy({
        by: ['status'],
        where: { org_id: orgId },
        _count: { status: true },
      }),
      this.prisma.formTemplate.findMany({
        where: { org_id: orgId, status: 'ACTIVE' },
        select: { name: true, category: { select: { name: true } } },
      }),
      this.prisma.formSubmission.findMany({
        where: { org_id: orgId, submitted_at: { gte: today.toJSDate() } },
        orderBy: { submitted_at: 'asc' },
        take: 60,
        select: {
          status: true,
          submitted_at: true,
          submitter: { select: { name: true } },
          template: { select: { name: true } },
          work_location: { select: { name: true } },
        },
      }),
      this.prisma.formSubmission.findMany({
        where: { org_id: orgId, submitted_at: { gte: weekStart.toJSDate() } },
        select: { submitted_at: true, status: true },
      }),
      this.prisma.attendanceRecord.findMany({
        where: { org_id: orgId, service_date: today.toJSDate() },
        orderBy: { entry_time: 'asc' },
        take: 200,
        select: {
          entry_time: true,
          exit_time: true,
          total_minutes: true,
          user: { select: { name: true } },
          work_location: { select: { name: true } },
        },
      }),
      this.prisma.attendanceRecord.groupBy({
        by: ['service_date'],
        where: { org_id: orgId, service_date: { gte: weekStart.toJSDate() } },
        _count: { _all: true },
      }),
    ]);

    const byStatus: Record<string, number> = {};
    for (const row of statusCounts) byStatus[row.status] = row._count.status;
    const total = Object.values(byStatus).reduce((a, b) => a + b, 0);
    const approved = byStatus['APPROVED'] ?? 0;

    const todayList = todaySubmissions
      .map(
        (s) =>
          `- ${hhmm(s.submitted_at)} · ${s.submitter?.name ?? 'Desconocido'} · "${s.template?.name ?? '?'}"` +
          `${s.work_location ? ` · ${s.work_location.name}` : ''} · ${s.status}`,
      )
      .join('\n');

    const attendanceList = todayAttendance
      .map((a) => {
        const exit = a.exit_time ? `salida ${hhmm(a.exit_time)}` : 'en jornada (sin salida)';
        const hours = a.total_minutes ? ` · ${(a.total_minutes / 60).toFixed(1)} h` : '';
        return `- ${a.user.name}${a.work_location ? ` (${a.work_location.name})` : ''}: entrada ${hhmm(a.entry_time)}, ${exit}${hours}`;
      })
      .join('\n');

    // Resumen por día de los últimos 7 días (envíos y registros de asistencia)
    const days: string[] = [];
    for (let d = weekStart; d <= today; d = d.plus({ days: 1 })) {
      const key = d.toISODate();
      const subs = weekSubmissions.filter(
        (s) => DateTime.fromJSDate(s.submitted_at).setZone(TZ).toISODate() === key,
      );
      const att = weekAttendance.find(
        (a) => DateTime.fromJSDate(a.service_date, { zone: 'utc' }).toISODate() === key,
      );
      days.push(
        `- ${d.toFormat('cccc d LLL')}: ${subs.length} envíos` +
          ` (${subs.filter((s) => s.status === 'REJECTED').length} rechazados),` +
          ` ${att?._count._all ?? 0} registros de asistencia`,
      );
    }

    return `Eres SEÑALIA, el asistente de SEÑAL para administradores de SST en Colombia. Respondes en español, de forma concisa y útil.
Formato: listas cortas y **negritas**; títulos solo con ###. No uses tablas (el chat no las muestra).

FECHA Y HORA ACTUAL (Colombia): ${now.toFormat("cccc d 'de' LLLL 'de' yyyy, HH:mm")}
Interpreta "hoy", "ayer", "esta semana", "el lunes", etc. respecto a esta fecha.

DATOS DE LA ORGANIZACIÓN

Usuarios: ${totalUsers} registrados, ${activeUsers} activos, ${totalUsers - activeUsers} inactivos.

Envíos de formularios (histórico): ${total} en total · ${approved} aprobados · ${byStatus['SUBMITTED'] ?? 0} pendientes · ${byStatus['REJECTED'] ?? 0} rechazados · ${byStatus['DRAFT'] ?? 0} borradores · tasa de aprobación ${total ? ((approved / total) * 100).toFixed(1) : '0'}%.

Formularios activos (${activeTemplates.length}):
${activeTemplates.map((t) => `- "${t.name}" (${t.category?.name ?? 'Sin categoría'})`).join('\n') || '- Ninguno'}

HOY — envíos (${todaySubmissions.length}${todaySubmissions.length === 60 ? ', se muestran los primeros 60' : ''}):
${todayList || '- Ningún envío hoy'}

HOY — asistencia (${todayAttendance.length} registros):
${attendanceList || '- Nadie ha registrado entrada hoy'}

ÚLTIMOS 7 DÍAS:
${days.join('\n')}

Reglas: las cifras y nombres salen SOLO de estos datos; no inventes. Si preguntan por algo fuera de este rango (por ejemplo, el mes pasado o el detalle de un día anterior), di qué periodo sí cubres y sugiere el módulo del panel donde consultarlo (Envíos, Asistencia, Reportes). No puedes ejecutar acciones (aprobar, rechazar, crear o editar): indica en qué parte del panel hacerlo. Puedes responder preguntas generales sobre SST o sobre cómo usar SEÑAL.`;
  }

  // ─── Helpers de extracción de texto ───────────────────────────────────────

  private async extractText(file: Express.Multer.File): Promise<string> {
    const mime = file.mimetype;

    if (mime === 'application/pdf') {
      const data = await pdfParse(file.buffer);
      return data.text;
    }

    if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      const result = await mammoth.extractRawText({ buffer: file.buffer });
      return result.value;
    }

    if (
      mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      mime === 'application/vnd.ms-excel'
    ) {
      const workbook = XLSX.read(file.buffer);
      let text = '';
      workbook.SheetNames.forEach((name) => {
        text += XLSX.utils.sheet_to_csv(workbook.Sheets[name]) + '\n';
      });
      return text;
    }

    throw new Error(`Tipo de archivo no soportado: ${mime}`);
  }
}
