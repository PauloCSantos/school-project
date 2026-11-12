import { createHash, createHmac, randomBytes, timingSafeEqual } from 'crypto';
import type { UnitOfWork } from '@/modules/@shared/application/unit-of-work';
import { ErrorKindEnum, RoleUsersEnum } from '@/modules/@shared/enums/enums';
import { AppError } from '@/modules/@shared/errors/errors';
import type { TokenData } from '@/modules/@shared/type/sharedTypes';
import { validId } from '@/modules/@shared/utils/validations';
import type { AcademicStructureQueryFacade } from '@/modules/schedule-lesson-management/application/academic-query.public';
import type { AcademicRoutineFacade } from '@/modules/evaluation-note-attendance-management/application/public';
import type { AcademicRoutineQueryFacade } from '@/modules/evaluation-note-attendance-management/application/academic-query.public';
import type { PeopleReferencesFacade } from '@/modules/user-management/application/public';
import type { AcademicQueryFacade, AcademicQueryRow } from './public';

export type AcademicViewRow = AcademicQueryRow;
const bad = (): never => {
  throw new AppError(ErrorKindEnum.BAD_REQUEST, 'BAD_REQUEST', 'Pedido inválido.');
};
const missing = (): never => {
  throw new AppError(ErrorKindEnum.NOT_FOUND, 'NOT_FOUND', 'Recurso não encontrado.');
};
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Read-only composition of public application DTOs in one consistent view. */
export class AcademicViewService implements AcademicQueryFacade {
  private readonly cursorSecret = randomBytes(32);
  constructor(
    private readonly unitOfWork: UnitOfWork,
    private readonly structure: AcademicStructureQueryFacade,
    private readonly routine: AcademicRoutineFacade & AcademicRoutineQueryFacade,
    private readonly people: PeopleReferencesFacade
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
    return this.unitOfWork.read(async () => {
      if (!['master', 'administrator', 'teacher', 'student'].includes(token.role))
        throw new AppError(ErrorKindEnum.FORBIDDEN, 'FORBIDDEN', 'Acesso não permitido.');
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
        throw new AppError(
          ErrorKindEnum.VALIDATION,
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
      const identity =
        token.role === 'student'
          ? (await this.people.ownParticipant(token)).profileId
          : undefined;
      if (identity && requestedStudent !== undefined && requestedStudent !== identity)
        missing();
      const selectedStudent =
        token.role === 'student' ? identity : (requestedStudent as string | undefined);
      if (selectedStudent !== undefined)
        await this.people.participant(token, selectedStudent, RoleUsersEnum.STUDENT);
      // Suppliers own lesson authority and return the complete authorized set.
      const lessons = (await this.structure.listAcademicLessons(token))
        .filter(lesson => lesson.state === 'active')
        .sort((a, b) => compare(a.id, b.id));
      if (
        token.role === 'teacher' &&
        selectedStudent !== undefined &&
        !lessons.some(lesson => lesson.studentIds.includes(selectedStudent))
      )
        missing();
      const selectedLessons = lessons.filter(
        lesson =>
          selectedStudent === undefined || lesson.studentIds.includes(selectedStudent)
      );
      const permittedStudents = new Map<string, { id: string; displayName: string }>();
      const candidates = new Set(
        selectedLessons
          .flatMap(lesson => lesson.studentIds)
          .filter(id => selectedStudent === undefined || selectedStudent === id)
      );
      for (const id of candidates) {
        try {
          await this.people.participant(token, id, RoleUsersEnum.STUDENT);
        } catch (error) {
          // An ineligible participant is omitted; infrastructure failures remain failures.
          if (error instanceof AppError && error.kind === ErrorKindEnum.NOT_FOUND)
            continue;
          throw error;
        }
        const [display] = await this.people.authorizedProfileDisplays(
          token,
          RoleUsersEnum.STUDENT,
          [id]
        );
        // Eligible People profiles supply a name; absence is an inconsistent producer result.
        if (display.displayName === null) throw new Error('Missing participant display');
        permittedStudents.set(id, { id, displayName: display.displayName });
      }
      const lessonIds = new Set(selectedLessons.map(lesson => lesson.id));
      const evaluations = (await this.routine.listEvaluations(token))
        .filter(
          evaluation =>
            evaluation.state === 'active' && lessonIds.has(evaluation.lessonId)
        )
        .sort((a, b) => compare(a.id, b.id));
      const evaluationIds = new Set(evaluations.map(evaluation => evaluation.id));
      const notes = (await this.routine.listGrades(token)).filter(
        note =>
          note.state === 'active' &&
          evaluationIds.has(note.evaluationId) &&
          (selectedStudent === undefined || note.studentId === selectedStudent)
      );
      const attendances = (await this.routine.listAttendance(token)).filter(
        attendance => attendance.state === 'active' && lessonIds.has(attendance.lessonId)
      );
      const rows: AcademicViewRow[] = [];
      for (const lesson of selectedLessons) {
        const studentIds = lesson.studentIds
          .filter(
            id =>
              permittedStudents.has(id) &&
              (selectedStudent === undefined || selectedStudent === id)
          )
          .sort(compare);
        const lessonEvaluations = evaluations.filter(e => e.lessonId === lesson.id);
        const occurrenceCount = await this.routine.countAttendanceOccurrences(token, {
          lessonId: lesson.id,
          dateFrom,
          dateTo,
        });
        const occurrences = attendances.filter(
          attendance =>
            attendance.lessonId === lesson.id &&
            attendance.occurredOn >= dateFrom &&
            attendance.occurredOn <= dateTo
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
                    n => n.evaluationId === evaluation.id && n.studentId === studentId
                  )
                : null;
            rows.push({
              rowId: `${lesson.id}/${studentId ?? '~no-student'}/${
                evaluation?.id ?? '~no-evaluation'
              }`,
              lesson: {
                id: lesson.id,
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
                    id: evaluation.id,
                    type: evaluation.type,
                    maxScore: evaluation.maxScore,
                  }
                : null,
              grade: note ? { id: note.id, score: note.score } : null,
              attendance: {
                occurrenceCount,
                presentCount: studentId
                  ? new Set(
                      occurrences
                        .filter(a => a.studentId === studentId && a.present)
                        .map(a => JSON.stringify([a.occurredOn, a.startTime]))
                    ).size
                  : 0,
              },
            });
          }
        }
      }
      // Versions invalidate the cursor even when a correction keeps visible values equal.
      const versions = (records: { id: string; version: number }[]) =>
        records
          .map(record => [record.id, record.version] as const)
          .sort((a, b) => compare(a[0], b[0]));
      const base = createHash('sha256')
        .update(
          JSON.stringify([
            rows,
            selectedLessons.map(lesson => [lesson.id, lesson.teacherId]),
            versions(selectedLessons),
            versions(evaluations),
            versions(notes),
            versions(attendances),
          ])
        )
        .digest('hex');
      if (cursor && cursor.base !== base)
        throw new AppError(
          ErrorKindEnum.CONFLICT,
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
