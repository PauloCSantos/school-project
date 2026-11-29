import { attendanceDate } from '../../application/services/attendance-date';
import { randomUUID } from 'crypto';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import type {
  HttpRequest,
  HttpResponseData,
  HttpServer,
} from '@/modules/@shared/infraestructure/http/http.interface';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { AppError } from '@/modules/@shared/errors/errors';
import { FunctionCalledEnum as Action, ErrorKindEnum } from '@/modules/@shared/enums/enums';
import type TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import type { AcademicRecordsService } from '../../application/services/academic-records.service';
import type { AcademicOccurrencesService } from '../../application/services/academic-occurrences.service';
type Kind = 'note' | 'attendance';
type Row = Awaited<ReturnType<AcademicRecordsService['get']>>['data'];
type Request = HttpRequest<
  Record<string, string>,
  Record<string, unknown>,
  unknown,
  Record<string, string | undefined>
>;
const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const weekdays = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const invalid = (): never => {
  throw new AppError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
};

/** Compatibility shapes are translated to the same individually authorized operations. */
export class LegacyIndividualRecordsRoute {
  constructor(
    private readonly server: HttpServer,
    private readonly tokens: TokenService,
    private readonly records: AcademicRecordsService,
    private readonly unitOfWork: UnitOfWork,
    private readonly occurrences: Pick<AcademicOccurrencesService, 'updateMark'>
  ) {}
  private body(raw: unknown, allowed: string[]): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
    const value = raw as Record<string, unknown>;
    if (Object.keys(value).some(key => !allowed.includes(key))) return invalid();
    return value;
  }
  private project(kind: Kind, row: Row) {
    return kind === 'note'
      ? {
          id: row.id,
          version: row.version,
          evaluation: row.evaluationId,
          student: row.studentId,
          note: row.score,
        }
      : {
          id: row.id,
          version: row.version,
          lesson: row.lessonId,
          student: row.studentId,
          present: row.present,
          date: row.occurredOn + 'T00:00:00.000Z',
          day: days[weekdays.indexOf(row.weekday!)],
          hour: row.startTime,
          studentsPresent: row.present ? [row.studentId!] : [],
        };
  }
  private safe(
    handler: (request: Request, context: TokenData) => Promise<HttpResponseData>,
    readOnly = false
  ) {
    return async (request: Request): Promise<HttpResponseData> => {
      try {
        const work = async () => {
          const raw = request.headers.authorization;
          const context = raw?.startsWith('Bearer ')
            ? await this.tokens.validateToken(raw.slice(7))
            : null;
          if (!context)
            throw new AppError(
              ErrorKindEnum.UNAUTHORIZED,
              'UNAUTHORIZED',
              'Sessão inválida.'
            );
          return handler(request, context);
        };
        return await (readOnly
          ? this.unitOfWork.read(work)
          : this.unitOfWork.write(work));
      } catch (error) {
        return mapErrorToHttp(error);
      }
    };
  }
  private commandHeaders(result: { receiptId: string; meta: { version: number } }) {
    return {
      'ETag': '"' + result.meta.version + '"',
      'Operation-Receipt': '/api/v1/operation-receipts/' + result.receiptId,
    };
  }
  routes(): void {
    for (const [root, kind] of [
      ['note', 'note'],
      ['attendance', 'attendance'],
    ] as const) {
      this.server.post(
        '/' + root,
        this.safe(async (r, t) => {
          const b = this.body(
            r.body,
            kind === 'note'
              ? ['evaluation', 'student', 'note']
              : ['lesson', 'date', 'day', 'hour', 'studentsPresent']
          );
          let raw: Record<string, unknown>;
          if (kind === 'note')
            raw = { evaluationId: b.evaluation, studentId: b.student, score: b.note };
          else {
            if (!Array.isArray(b.studentsPresent) || b.studentsPresent.length !== 1)
              return invalid();
            raw = {
              lessonId: b.lesson,
              studentId: b.studentsPresent[0],
              present: true,
              occurredOn: attendanceDate(b.date).toISOString().slice(0, 10),
              weekday: weekdays[days.indexOf(b.day as string)],
              startTime: b.hour,
            };
          }
          const result = await this.records.create(kind, t, raw, randomUUID());
          return { statusCode: 201, body: { id: result.data.id } };
        }),
        []
      );
      this.server.get(
        '/' + root + '/:id',
        this.safe(
          async (r, t) => ({
            statusCode: 200,
            body: this.project(kind, (await this.records.get(kind, t, r.params.id)).data),
          }),
          true
        ),
        []
      );
      this.server.get(
        '/' + root + 's',
        this.safe(async (r, t) => {
          const size = Number(r.query.quantity ?? 10),
            offset = Number(r.query.offset ?? 0);
          if (
            !Number.isInteger(size) ||
            size < 1 ||
            !Number.isInteger(offset) ||
            offset < 0
          )
            return invalid();
          const rows = await this.records.all(kind, t);
          return {
            statusCode: 200,
            body: rows.slice(offset, offset + size).map(row => this.project(kind, row)),
          };
        }, true),
        []
      );
      this.server.patch(
        '/' + root,
        this.safe(async (r, t) => {
          const b = this.body(
            r.body,
            kind === 'note'
              ? ['id', 'evaluation', 'student', 'note', 'reason']
              : ['id', 'lesson', 'date', 'day', 'hour', 'studentsPresent']
          );
          if (typeof b.id !== 'string') return invalid();
          const current = await this.records.get(kind, t, b.id);
          let raw: Record<string, unknown>;
          if (kind === 'note') {
            if (
              (b.evaluation !== undefined &&
                b.evaluation !== current.data.evaluationId) ||
              (b.student !== undefined && b.student !== current.data.studentId)
            )
              return invalid();
            raw = {
              score: b.note,
              ...(b.reason !== undefined ? { reason: b.reason } : {}),
            };
          } else {
            if (b.lesson !== undefined && b.lesson !== current.data.lessonId)
              return invalid();
            if (
              b.studentsPresent !== undefined &&
              (!Array.isArray(b.studentsPresent) ||
                b.studentsPresent.length > 1 ||
                (b.studentsPresent.length === 1 &&
                  b.studentsPresent[0] !== current.data.studentId))
            )
              return invalid();
            raw = {
              ...(b.date !== undefined
                ? { occurredOn: attendanceDate(b.date).toISOString().slice(0, 10) }
                : {}),
              ...(b.day !== undefined
                ? { weekday: weekdays[days.indexOf(b.day as string)] }
                : {}),
              ...(b.hour !== undefined ? { startTime: b.hour } : {}),
              ...(Array.isArray(b.studentsPresent)
                ? { present: b.studentsPresent.length === 1 }
                : {}),
            };
          }
          if (kind === 'attendance' && current.data.realizedOccurrenceId) {
            const result = await this.occurrences.updateMark(
              t, b.id, undefined, r.headers['if-match'], r.headers['idempotency-key'],
              { method: 'PATCH', action: Action.UPDATE, path: '/attendance', body: raw }
            );
            return {
              statusCode: 200,
              body: this.project(kind, result.data),
              headers: this.commandHeaders(result),
            };
          }
          const result = await this.records.patch(
            kind,
            t,
            b.id,
            raw,
            '"' + current.meta.version + '"'
          );
          return { statusCode: 200, body: this.project(kind, result.data) };
        }),
        []
      );
      this.server.delete(
        '/' + root + '/:id',
        this.safe(async (r, t) => {
          const current = await this.records.get(kind, t, r.params.id);
          const version = '"' + current.meta.version + '"';
          if (kind === 'attendance' && current.data.realizedOccurrenceId) {
            const result = await this.occurrences.updateMark(
              t, r.params.id, current.data.studentId, r.headers['if-match'], r.headers['idempotency-key'],
              { method: 'DELETE', action: Action.REMOVE, path: '/attendance/' + r.params.id, body: { present: false } }
            );
            return {
              statusCode: 200,
              body: { message: 'Operation completed successfully' },
              headers: this.commandHeaders(result),
            };
          }
          if (kind === 'attendance')
            await this.records.entry(
              t,
              r.params.id,
              current.data.studentId!,
              version,
              true
            );
          else await this.records.deactivate(kind, t, r.params.id, version);
          return {
            statusCode: 200,
            body: { message: 'Operation completed successfully' },
          };
        }),
        []
      );
    }
    for (const [action, field, remove] of [
      ['add', 'newStudentsList', false],
      ['remove', 'studentsListToRemove', true],
    ] as const) {
      this.server.post(
        '/attendance/' + action + '/students',
        this.safe(async (r, t) => {
          const b = this.body(r.body, ['id', field]);
          const students = b[field];
          if (
            typeof b.id !== 'string' ||
            !Array.isArray(students) ||
            students.length !== 1 ||
            typeof students[0] !== 'string'
          )
            return invalid();
          const current = await this.records.get('attendance', t, b.id);
          if (current.data.realizedOccurrenceId) {
            const result = await this.occurrences.updateMark(
              t, b.id, students[0], r.headers['if-match'], r.headers['idempotency-key'],
              { method: 'POST', action: remove ? Action.REMOVE : Action.ADD,
                path: '/attendance/' + action + '/students', body: { present: !remove } }
            );
            return {
              statusCode: 200,
              body: { message: 'Operation completed successfully' },
              headers: this.commandHeaders(result),
            };
          }
          await this.records.entry(
            t,
            b.id,
            students[0],
            '"' + current.meta.version + '"',
            remove
          );
          return {
            statusCode: 200,
            body: { message: 'Operation completed successfully' },
          };
        }),
        []
      );
    }
  }
}
