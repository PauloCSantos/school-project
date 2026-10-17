import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { TokenData } from '@/modules/@shared/type/sharedTypes';
import { validId } from '@/modules/@shared/utils/validations';
import LessonGateway from '@/modules/schedule-lesson-management/application/gateway/lesson.gateway';
import EvaluationGateway from '@/modules/evaluation-note-attendance-management/application/gateway/evaluation.gateway';
import NoteGateway from '@/modules/evaluation-note-attendance-management/application/gateway/note.gateway';
import AttendanceGateway from '@/modules/evaluation-note-attendance-management/application/gateway/attendance.gateway';
import UserGateway from '@/modules/user-management/application/gateway/user.gateway';
import StudentGateway from '@/modules/user-management/application/gateway/student.gateway';
import TeacherGateway from '@/modules/user-management/application/gateway/teacher.gateway';
import TenantGateway from '@/modules/authentication-authorization-management/application/gateway/tenant.gateway';
import { LessonMeeting } from '@/modules/schedule-lesson-management/domain/entity/lesson.entity';

type Versioned<T> = T & { version(tenant: string, id: string): number };
export type AcademicViewRow = {
  rowId: string;
  lesson: { id: string; name: string; semester: 1 | 2; meetings: LessonMeeting[] };
  student: { id: string; displayName: string } | null;
  evaluation: { id: string; type: string; maxScore: number } | null;
  grade: { id: string; score: number } | null;
  attendance: { occurrenceCount: number; presentCount: number };
};
export class AcademicViewError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
const bad = (): never => {
  throw new AcademicViewError(400, 'BAD_REQUEST', 'Pedido inválido.');
};
const missing = (): never => {
  throw new AcademicViewError(404, 'NOT_FOUND', 'Recurso não encontrado.');
};
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Read model over the same gateways/root used by the academic commands. */
export class AcademicViewService {
  private readonly cursorSecret = randomBytes(32);
  constructor(
    private readonly database: MemoryDatabase,
    private readonly lessons: Versioned<LessonGateway>,
    private readonly evaluations: Versioned<EvaluationGateway>,
    private readonly notes: Versioned<NoteGateway>,
    private readonly attendances: Versioned<AttendanceGateway>,
    private readonly users: UserGateway,
    private readonly students: StudentGateway,
    private readonly teachers: TeacherGateway,
    private readonly tenants: TenantGateway
  ) {}
  private date(value: unknown): string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return bad();
    const date = new Date(value);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value)
      return bad();
    return value;
  }
  private cursor(value: unknown, scope: string): { base: string; after: string } {
    if (typeof value !== 'string' || value.length > 4096) return bad();
    try {
      const parts = value.split('.');
      if (parts.length !== 2) return bad();
      const [payload, signature] = parts;
      if (
        !payload ||
        !signature ||
        !/^[A-Za-z0-9_-]+$/.test(payload) ||
        !/^[A-Za-z0-9_-]+$/.test(signature) ||
        Buffer.from(payload, 'base64url').toString('base64url') !== payload ||
        Buffer.from(signature, 'base64url').toString('base64url') !== signature
      )
        return bad();
      const expected = createHmac('sha256', this.cursorSecret).update(payload).digest();
      const actual = Buffer.from(signature ?? '', 'base64url');
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
        return bad();
      const decoded: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString());
      if (
        !Array.isArray(decoded) ||
        decoded.length !== 3 ||
        decoded[0] !== scope ||
        typeof decoded[1] !== 'string' ||
        typeof decoded[2] !== 'string'
      )
        return bad();
      return { base: decoded[1], after: decoded[2] };
    } catch {
      return bad();
    }
  }
  async list(token: TokenData, query: Record<string, unknown>) {
    return this.database.read(async () => {
      if (!['master', 'administrator', 'teacher', 'student'].includes(token.role))
        throw new AcademicViewError(403, 'FORBIDDEN', 'Acesso não permitido.');
      if (
        Object.keys(query).some(
          k =>
            !['dateFrom', 'dateTo', 'studentId', 'page[size]', 'page[after]'].includes(k)
        )
      )
        bad();
      const dateFrom = this.date(query.dateFrom),
        dateTo = this.date(query.dateTo);
      if (dateFrom > dateTo)
        throw new AcademicViewError(
          422,
          'INVALID_PERIOD',
          'Intervalo de datas inválido.'
        );
      const sizeRaw = query['page[size]'] ?? '25';
      if (
        typeof sizeRaw !== 'string' ||
        !/^[1-9][0-9]*$/.test(sizeRaw) ||
        Number(sizeRaw) > 100
      )
        bad();
      const size = Number(sizeRaw);
      const requestedStudent = query.studentId;
      if (
        requestedStudent !== undefined &&
        (typeof requestedStudent !== 'string' || !validId(requestedStudent))
      )
        bad();
      const scope = createHash('sha256')
        .update(
          JSON.stringify([
            token.masterId,
            token.email,
            token.role,
            dateFrom,
            dateTo,
            requestedStudent ?? null,
            size,
            'lesson/student/evaluation',
          ])
        )
        .digest('hex');
      const cursor =
        query['page[after]'] === undefined
          ? null
          : this.cursor(query['page[after]'], scope);
      const tenant = (await this.tenants.find(token.masterId)) ?? missing();
      const eligible = (email: string, role: string) =>
        (tenant.tenantUserRolesMap.get(email) ?? []).some(
          m => m.role === role && m.isActive && !m.isPending
        );
      let identity: string | undefined;
      if (token.role === 'teacher' || token.role === 'student') {
        const user = (await this.users.findByEmail(token.email)) ?? missing();
        const profile =
          token.role === 'teacher'
            ? await this.teachers.findByBaseUserId(token.masterId, user.id.value)
            : await this.students.findByBaseUserId(token.masterId, user.id.value);
        if (
          !profile ||
          !profile.isActive ||
          profile.isPending ||
          !eligible(user.email, token.role)
        )
          missing();
        identity = profile!.id.value;
      }
      if (
        token.role === 'student' &&
        requestedStudent !== undefined &&
        requestedStudent !== identity
      )
        missing();
      const selectedStudent = token.role === 'student' ? identity : requestedStudent;
      const permittedStudents = new Map<string, { id: string; displayName: string }>();
      for (const profile of await this.students.findAll(
        token.masterId,
        Number.MAX_SAFE_INTEGER,
        0
      )) {
        if (!profile.isActive || profile.isPending) continue;
        const user = await this.users.find(profile.userId);
        if (user && eligible(user.email, 'student'))
          permittedStudents.set(profile.id.value, {
            id: profile.id.value,
            displayName: user.name.fullName(),
          });
      }
      const lessons = (
        await this.lessons.findAll(token.masterId, Number.MAX_SAFE_INTEGER, 0)
      )
        .filter(
          l =>
            l.isActive &&
            !l.isPending &&
            (token.role !== 'teacher' || l.teacher === identity) &&
            (token.role !== 'student' || l.studentsList.includes(identity!))
        )
        .sort((a, b) => compare(a.id.value, b.id.value));
      if (
        selectedStudent !== undefined &&
        (!permittedStudents.has(selectedStudent as string) ||
          (token.role === 'teacher' &&
            !lessons.some(l => l.studentsList.includes(selectedStudent as string))))
      )
        missing();
      const selectedLessons = lessons.filter(
        l =>
          selectedStudent === undefined ||
          l.studentsList.includes(selectedStudent as string)
      );
      const lessonIds = new Set(selectedLessons.map(l => l.id.value));
      const evaluations = (
        await this.evaluations.findAll(token.masterId, Number.MAX_SAFE_INTEGER, 0)
      )
        .filter(e => e.isActive && !e.isPending && lessonIds.has(e.lesson))
        .sort((a, b) => compare(a.id.value, b.id.value));
      const evaluationIds = new Set(evaluations.map(e => e.id.value));
      const notes = (
        await this.notes.findAll(token.masterId, Number.MAX_SAFE_INTEGER, 0)
      ).filter(
        n =>
          n.isActive &&
          !n.isPending &&
          evaluationIds.has(n.evaluation) &&
          (selectedStudent === undefined || n.student === selectedStudent)
      );
      const attendances = (
        await this.attendances.findAll(token.masterId, Number.MAX_SAFE_INTEGER, 0)
      ).filter(a => a.isActive && !a.isPending && lessonIds.has(a.lesson));
      const rows: AcademicViewRow[] = [];
      for (const lesson of selectedLessons) {
        const studentIds = lesson.studentsList
          .filter(
            id =>
              permittedStudents.has(id) &&
              (selectedStudent === undefined || selectedStudent === id)
          )
          .sort(compare);
        const lessonEvaluations = evaluations.filter(e => e.lesson === lesson.id.value);
        const occurrences = attendances.filter(
          a =>
            a.lesson === lesson.id.value &&
            a.date.toISOString().slice(0, 10) >= dateFrom &&
            a.date.toISOString().slice(0, 10) <= dateTo
        );
        // Explicit null markers make identity independent of display values, grades and indices.
        for (const studentId of studentIds.length
          ? studentIds
          : token.role === 'student' || selectedStudent !== undefined
            ? []
            : [null]) {
          for (const evaluation of lessonEvaluations.length
            ? lessonEvaluations
            : [null]) {
            const note =
              evaluation && studentId
                ? notes.find(
                    n => n.evaluation === evaluation.id.value && n.student === studentId
                  )
                : null;
            rows.push({
              rowId: `${lesson.id.value}/${studentId ?? '~no-student'}/${
                evaluation?.id.value ?? '~no-evaluation'
              }`,
              lesson: {
                id: lesson.id.value,
                name: lesson.name,
                semester: lesson.semester,
                meetings: lesson.meetings.map(m => ({
                  id: m.id,
                  weekday: m.weekday,
                  startTime: m.startTime,
                })),
              },
              student: studentId ? permittedStudents.get(studentId)! : null,
              evaluation: evaluation
                ? {
                    id: evaluation.id.value,
                    type: evaluation.type,
                    maxScore: evaluation.value,
                  }
                : null,
              grade: note ? { id: note.id.value, score: note.note } : null,
              attendance: {
                occurrenceCount: occurrences.length,
                presentCount: studentId
                  ? occurrences.filter(a => a.studentsPresent.includes(studentId)).length
                  : 0,
              },
            });
          }
        }
      }
      const versions = <T extends { id: { value: string } }>(
        records: T[],
        repo: { version(tenant: string, id: string): number }
      ) =>
        records
          .map(r => [r.id.value, repo.version(token.masterId, r.id.value)])
          .sort((a, b) => compare(String(a[0]), String(b[0])));
      const base = createHash('sha256')
        .update(
          JSON.stringify([
            rows,
            selectedLessons.map(l => [l.id.value, l.teacher]),
            versions(selectedLessons, this.lessons),
            versions(evaluations, this.evaluations),
            versions(notes, this.notes),
            versions(attendances, this.attendances),
          ])
        )
        .digest('hex');
      if (cursor && cursor.base !== base)
        throw new AcademicViewError(
          409,
          'QUERY_CONFLICT',
          'Os dados foram alterados. Reinicie a consulta.'
        );
      const start = cursor ? rows.findIndex(row => row.rowId === cursor.after) + 1 : 0;
      if (cursor && start === 0) bad();
      const data = rows.slice(start, start + size);
      let next: string | null = null;
      if (start + size < rows.length) {
        const payload = Buffer.from(
          JSON.stringify([scope, base, data[data.length - 1].rowId])
        ).toString('base64url');
        next =
          payload +
          '.' +
          createHmac('sha256', this.cursorSecret).update(payload).digest('base64url');
      }
      return {
        data,
        page: { next },
        period: { dateFrom, dateTo, scope: 'attendance-only' as const },
      };
    });
  }
}
