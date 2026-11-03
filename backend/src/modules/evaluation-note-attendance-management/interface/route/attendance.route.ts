import {
  HttpServer,
  HttpResponseData,
  HttpRequest,
} from '@/modules/@shared/infraestructure/http/http.interface';
import AttendanceController from '../controller/attendance.controller';
import {
  CreateAttendanceInputDto,
  UpdateAttendanceInputDto,
  FindAttendanceInputDto,
  AddStudentsInputDto,
  RemoveStudentsInputDto,
  DeleteAttendanceInputDto,
  FindAllAttendanceInputDto,
} from '../../application/dto/attendance-usecase.dto';
import AuthUserMiddleware from '@/modules/@shared/application/middleware/authUser.middleware';
import { createRequestMiddleware } from '@/modules/@shared/application/middleware/request.middleware';
import { FunctionCalledEnum, HttpStatus } from '@/modules/@shared/enums/enums';
import { mapErrorToHttp } from '@/modules/@shared/infraestructure/http/error.mapper';
import { AttendanceNotFoundError } from '../../application/errors/attendance-not-found.error';

export default class AttendanceRoute {
  constructor(
    private readonly attendanceController: AttendanceController,
    private readonly httpGateway: HttpServer,
    private readonly authMiddleware: AuthUserMiddleware
  ) {}

  public routes(): void {
    const REQUIRED_FIELDS_ALL = ['quantity', 'offset'];
    const REQUIRED_FIELDS_ADD = ['id', 'newStudentsList'];
    const REQUIRED_FIELDS_REMOVE = ['id', 'studentsListToRemove'];
    const REQUIRED_FIELDS = ['date', 'lesson', 'studentsPresent', 'hour', 'day'];
    const REQUIRED_FIELD = ['id'];

    this.httpGateway.get('/attendances', this.findAllAttendances.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND_ALL, REQUIRED_FIELDS_ALL),
    ]);

    this.httpGateway.post('/attendance', this.createAttendance.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.CREATE, REQUIRED_FIELDS),
    ]);

    this.httpGateway.get('/attendance/:id', this.findAttendance.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.FIND, REQUIRED_FIELD),
    ]);

    this.httpGateway.patch('/attendance', this.updateAttendance.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.UPDATE, REQUIRED_FIELDS),
    ]);

    this.httpGateway.delete('/attendance/:id', this.deleteAttendance.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.DELETE, REQUIRED_FIELD),
    ]);

    this.httpGateway.post('/attendance/add/students', this.addStudents.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.ADD, REQUIRED_FIELDS_ADD),
    ]);

    this.httpGateway.post('/attendance/remove/students', this.removeStudents.bind(this), [
      this.authMiddleware,
      createRequestMiddleware(FunctionCalledEnum.REMOVE, REQUIRED_FIELDS_REMOVE),
    ]);
  }

  private async findAllAttendances(
    req: HttpRequest<
      Record<string, never>,
      FindAllAttendanceInputDto,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { quantity, offset } = req.query;
      const response = await this.attendanceController.findAll(
        {
          quantity,
          offset,
        },
        req.tokenData!
      );

      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async createAttendance(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      CreateAttendanceInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.attendanceController.create(input, req.tokenData!);

      return { statusCode: HttpStatus.CREATED, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async findAttendance(
    req: HttpRequest<
      FindAttendanceInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.attendanceController.find({ id }, req.tokenData!);

      if (!response) {
        throw new AttendanceNotFoundError(id);
      }

      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async updateAttendance(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      UpdateAttendanceInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.attendanceController.update(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async deleteAttendance(
    req: HttpRequest<
      DeleteAttendanceInputDto,
      Record<string, never>,
      Record<string, never>,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const { id } = req.params;
      const response = await this.attendanceController.delete({ id }, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async addStudents(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      AddStudentsInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.attendanceController.addStudents(input, req.tokenData!);
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private async removeStudents(
    req: HttpRequest<
      Record<string, never>,
      Record<string, never>,
      RemoveStudentsInputDto,
      Record<string, never>
    >
  ): Promise<HttpResponseData> {
    try {
      const input = req.body;
      const response = await this.attendanceController.removeStudents(
        input,
        req.tokenData!
      );
      return { statusCode: HttpStatus.OK, body: response };
    } catch (error) {
      return this.handleError(error);
    }
  }

  private handleError(error: unknown): HttpResponseData {
    return mapErrorToHttp(error);
  }
}
