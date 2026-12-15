import { provisionLegacyRole } from '../support/onboarding';
import type { Application } from 'express';
import { MemoryDatabase } from '@/modules/@shared/infraestructure/memory/memory-database';
import { MemoryUnitOfWork } from '@/modules/@shared/infraestructure/memory/memory-unit-of-work';
import { MemoryAcademicHistory } from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/academic-history.repository';
import supertest from 'supertest';
import { ExpressAdapter } from '@/modules/@shared/infraestructure/http/express.adapter';
import AuthUserMiddleware from '@/modules/@shared/interface/middleware/authUser.middleware';
import { PoliciesService } from '@/modules/@shared/application/services/policies.service';
import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import TokenService from '@/modules/authentication-authorization-management/infrastructure/services/token.service';
import AuthUser from '@/modules/authentication-authorization-management/domain/entity/user.entity';
import { AuthUserService } from '@/modules/authentication-authorization-management/infrastructure/services/user-entity.service';
import MemorySubjectRepository from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/subject.repository';
import CreateSubject from '@/modules/subject-curriculum-management/application/usecases/subject/create.usecase';
import FindSubject from '@/modules/subject-curriculum-management/application/usecases/subject/find.usecase';
import FindAllSubject from '@/modules/subject-curriculum-management/application/usecases/subject/find-all.usecase';
import UpdateSubject from '@/modules/subject-curriculum-management/application/usecases/subject/update.usecase';
import DeleteSubject from '@/modules/subject-curriculum-management/application/usecases/subject/delete.usecase';
import { SubjectController } from '@/modules/subject-curriculum-management/interface/controller/subject.controller';
import { SubjectRoute } from '@/modules/subject-curriculum-management/interface/route/subject.route';
import MemoryCurriculumRepository from '@/modules/subject-curriculum-management/infrastructure/repositories/memory-repository/curriculum.repository';
import CreateCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/create.usecase';
import FindCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/find.usecase';
import FindAllCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/find-all.usecase';
import UpdateCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/update.usecase';
import DeleteCurriculum from '@/modules/subject-curriculum-management/application/usecases/curriculum/delete.usecase';
import AddSubjects from '@/modules/subject-curriculum-management/application/usecases/curriculum/add-subjects.usecase';
import RemoveSubjects from '@/modules/subject-curriculum-management/application/usecases/curriculum/remove-subjects.usecase';
import { CurriculumController } from '@/modules/subject-curriculum-management/interface/controller/curriculum.controller';
import { CurriculumRoute } from '@/modules/subject-curriculum-management/interface/route/curriculum.route';

let tokenService: TokenService;

async function makeToken(): Promise<string> {
  const authService = new AuthUserService();
  const authUser = new AuthUser(
    {
      email: 'subjectcurriculum@example.com',
      password: 'StrongPass1!',
      isHashed: false,
    },
    authService
  );
  const masterId = new Id().value;
  return tokenService.generateToken(authUser, masterId, RoleUsersEnum.MASTER, '30m');
}

async function authHeader() {
  const token = await makeToken();
  return { authorization: token };
}

describe('Subject curriculum management module end to end test', () => {
  let subjectRepository: MemorySubjectRepository;
  let curriculumRepository: MemoryCurriculumRepository;
  let app: Application;

  beforeEach(() => {
    const database = new MemoryDatabase();
    subjectRepository = new MemorySubjectRepository(undefined, database);
    curriculumRepository = new MemoryCurriculumRepository(undefined, database);
    const policiesService = new PoliciesService();

    tokenService = new TokenService('e2e-secret');

    const createSubjectUsecase = new CreateSubject(subjectRepository, policiesService);
    const findSubjectUsecase = new FindSubject(subjectRepository, policiesService);
    const findAllSubjectUsecase = new FindAllSubject(subjectRepository, policiesService);
    const updateSubjectUsecase = new UpdateSubject(subjectRepository, policiesService);
    const deleteSubjectUsecase = new DeleteSubject(subjectRepository, policiesService);

    const subjectController = new SubjectController(
      createSubjectUsecase,
      findSubjectUsecase,
      findAllSubjectUsecase,
      updateSubjectUsecase,
      deleteSubjectUsecase
    );

    const createCurriculumUsecase = new CreateCurriculum(
      curriculumRepository,
      policiesService,
      subjectRepository
    );
    const findCurriculumUsecase = new FindCurriculum(
      curriculumRepository,
      policiesService
    );
    const findAllCurriculumUsecase = new FindAllCurriculum(
      curriculumRepository,
      policiesService
    );
    const updateCurriculumUsecase = new UpdateCurriculum(
      curriculumRepository,
      policiesService
    );
    const deleteCurriculumUsecase = new DeleteCurriculum(
      curriculumRepository,
      policiesService
    );
    const addSubjectsUsecase = new AddSubjects(
      curriculumRepository,
      policiesService,
      subjectRepository
    );
    const removeSubjectsUsecase = new RemoveSubjects(
      curriculumRepository,
      policiesService,
      subjectRepository,
      new MemoryAcademicHistory(database),
      (organization, id) => curriculumRepository.version(organization, id)
    );

    const curriculumController = new CurriculumController(
      createCurriculumUsecase,
      findCurriculumUsecase,
      findAllCurriculumUsecase,
      updateCurriculumUsecase,
      deleteCurriculumUsecase,
      addSubjectsUsecase,
      removeSubjectsUsecase
    );

    const expressHttp = new ExpressAdapter(new MemoryUnitOfWork(database));
    const authMiddlewareSubject = new AuthUserMiddleware(tokenService, [
      RoleUsersEnum.MASTER,
      RoleUsersEnum.ADMINISTRATOR,
      RoleUsersEnum.STUDENT,
      RoleUsersEnum.TEACHER,
      RoleUsersEnum.WORKER,
    ]);
    const authMiddlewareCurriculum = new AuthUserMiddleware(tokenService, [
      RoleUsersEnum.MASTER,
      RoleUsersEnum.ADMINISTRATOR,
      RoleUsersEnum.STUDENT,
      RoleUsersEnum.TEACHER,
      RoleUsersEnum.WORKER,
    ]);

    new SubjectRoute(subjectController, expressHttp, authMiddlewareSubject).routes();
    new CurriculumRoute(
      curriculumController,
      expressHttp,
      authMiddlewareCurriculum
    ).routes();

    app = expressHttp.getNativeServer();
  });

  const createSubjectFixture = async (headers: { authorization: string }) => {
    const response = await supertest(app)
      .post('/subject')
      .set(headers)
      .send({ name: 'Referenced subject', description: '' });
    expect(response.status).toBe(201);
    return response.body.id as string;
  };

  describe('Subject', () => {
    describe('On error', () => {
      describe('MIDDLEWARE /subject', () => {
        it('should return 401 when authorization header is missing', async () => {
          const response = await supertest(app).get('/subjects');

          expect(response.status).toBe(401);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 401 when token is invalid', async () => {
          const response = await supertest(app)
            .get('/subjects')
            .set('authorization', 'invalid');

          expect(response.status).toBe(401);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('POST /subject', () => {
        it('should return 422 when the data to create a subject is wrong', async () => {
          const headers = await authHeader();
          const response = await supertest(app)
            .post('/subject')
            .set(headers)
            .send({
              name: 123,
              description: ['invalid'],
            });

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('GET /subject/:id', () => {
        it('should return 400 when the ID is wrong or non-standard', async () => {
          const headers = await authHeader();
          const response = await supertest(app).get('/subject/123').set(headers);

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 404 when subject does not exist', async () => {
          const headers = await authHeader();
          const response = await supertest(app)
            .get(`/subject/${new Id().value}`)
            .set(headers);

          expect(response.status).toBe(404);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('PATCH /subject', () => {
        it('should return 400 when id is missing on body', async () => {
          const headers = await authHeader();
          const response = await supertest(app).patch('/subject').set(headers).send({
            name: 'No id',
          });

          expect(response.status).toBe(400);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 422 when id is malformed', async () => {
          const headers = await authHeader();
          const response = await supertest(app).patch('/subject').set(headers).send({
            id: '123',
            name: 'Bad id',
          });

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 422 when the data to update a subject is wrong', async () => {
          const headers = await authHeader();
          const created = await supertest(app).post('/subject').set(headers).send({
            name: 'Math',
            description: 'Described a subject',
          });

          const response = await supertest(app).patch('/subject').set(headers).send({
            id: created.body.id,
            name: 999,
          });

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 404 when trying to update a non-existent subject', async () => {
          const headers = await authHeader();
          const response = await supertest(app).patch('/subject').set(headers).send({
            id: new Id().value,
            name: 'Edited',
          });

          expect(response.status).toBe(404);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('DELETE /subject/:id', () => {
        it('should return 422 when the ID is wrong or non-standard', async () => {
          const headers = await authHeader();
          const response = await supertest(app).delete('/subject/123').set(headers);

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 404 when trying to delete a non-existent subject', async () => {
          const headers = await authHeader();
          const response = await supertest(app)
            .delete(`/subject/${new Id().value}`)
            .set(headers);

          expect(response.status).toBe(404);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });
    });

    describe('On success', () => {
      describe('GET /subjects (empty state)', () => {
        it('should return empty array when there are no subjects', async () => {
          const headers = await authHeader();
          const response = await supertest(app).get('/subjects').set(headers);

          expect(response.status).toBe(200);
          expect(Array.isArray(response.body)).toBe(true);
          expect(response.body.length).toBe(0);
        });
      });

      describe('POST /subject', () => {
        it('should create a subject', async () => {
          const headers = await authHeader();
          const response = await supertest(app).post('/subject').set(headers).send({
            name: 'Physics',
            description: 'Classical mechanics',
          });

          expect(response.status).toBe(201);
          expect(response.body).toBeDefined();
          expect(response.body.id).toBeDefined();
        });
      });

      describe('GET /subject/:id', () => {
        it('should find a subject by ID', async () => {
          const headers = await authHeader();
          const created = await supertest(app).post('/subject').set(headers).send({
            name: 'Chemistry',
            description: 'Organic chemistry',
          });

          const response = await supertest(app)
            .get(`/subject/${created.body.id}`)
            .set(headers);

          expect(response.status).toBe(200);
          expect(response.body).toBeDefined();
        });
      });

      describe('GET /subjects', () => {
        it('should find all subjects', async () => {
          const headers = await authHeader();

          await supertest(app).post('/subject').set(headers).send({
            name: 'Biology',
            description: 'Cells and DNA',
          });
          await supertest(app).post('/subject').set(headers).send({
            name: 'History',
            description: 'World history',
          });

          const response = await supertest(app).get('/subjects').set(headers);

          expect(response.status).toBe(200);
          expect(Array.isArray(response.body)).toBe(true);
          expect(response.body.length).toBe(2);
        });
      });

      describe('PATCH /subject', () => {
        it('should update a subject by ID', async () => {
          const headers = await authHeader();
          const created = await supertest(app).post('/subject').set(headers).send({
            name: 'Geography',
            description: 'Maps and climate',
          });

          const response = await supertest(app).patch('/subject').set(headers).send({
            id: created.body.id,
            description: 'Maps and climates',
          });

          expect(response.status).toBe(200);
          expect(response.body).toBeDefined();
        });
      });

      describe('DELETE /subject/:id', () => {
        it('should delete a subject by ID', async () => {
          const headers = await authHeader();
          const created = await supertest(app).post('/subject').set(headers).send({
            name: 'Philosophy',
            description: 'Epistemology',
          });

          const response = await supertest(app)
            .delete(`/subject/${created.body.id}`)
            .set(headers);

          expect(response.status).toBe(200);
          expect(response.body).toBeDefined();
        });
      });
    });
  });

  describe('Curriculum', () => {
    describe('On error', () => {
      describe('MIDDLEWARE /curriculum', () => {
        it('should return 401 when authorization header is missing', async () => {
          const response = await supertest(app).get('/curriculums');

          expect(response.status).toBe(401);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 401 when token is invalid', async () => {
          const response = await supertest(app)
            .get('/curriculums')
            .set('authorization', 'invalid');

          expect(response.status).toBe(401);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('POST /curriculum', () => {
        it('should return 422 when the data to create a curriculum is wrong', async () => {
          const headers = await authHeader();
          const response = await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 321,
              yearsToComplete: 5,
              subjectsList: [await createSubjectFixture(headers)],
            });

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('GET /curriculum/:id', () => {
        it('should return 422 when the ID is wrong or non-standard', async () => {
          const headers = await authHeader();
          const response = await supertest(app).get('/curriculum/123').set(headers);

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 404 when curriculum does not exist', async () => {
          const headers = await authHeader();
          const response = await supertest(app)
            .get(`/curriculum/${new Id().value}`)
            .set(headers);

          expect(response.status).toBe(404);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('PATCH /curriculum', () => {
        it('should return 400 when id is missing on body', async () => {
          const headers = await authHeader();
          const response = await supertest(app).patch('/curriculum').set(headers).send({
            name: 'No id',
          });

          expect(response.status).toBe(400);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 422 when id is malformed', async () => {
          const headers = await authHeader();
          const response = await supertest(app).patch('/curriculum').set(headers).send({
            id: '123',
            name: 'Bad id',
          });

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 422 when the data to update a curriculum is wrong', async () => {
          const headers = await authHeader();
          const created = await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Ensino Médio',
              subjectsList: [await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });

          const response = await supertest(app).patch('/curriculum').set(headers).send({
            id: created.body.id,
            yearsToComplete: -999,
          });

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 404 when trying to update a non-existent curriculum', async () => {
          const headers = await authHeader();
          const response = await supertest(app).patch('/curriculum').set(headers).send({
            id: new Id().value,
            name: 'Updated',
          });

          expect(response.status).toBe(404);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('DELETE /curriculum/:id', () => {
        it('should return 422 when the ID is wrong or non-standard', async () => {
          const headers = await authHeader();
          const response = await supertest(app).delete('/curriculum/123').set(headers);

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 404 when trying to delete a non-existent curriculum', async () => {
          const headers = await authHeader();
          const response = await supertest(app)
            .delete(`/curriculum/${new Id().value}`)
            .set(headers);

          expect(response.status).toBe(404);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('POST /curriculum/subject/add', () => {
        it('should return 422 when subjects list is invalid', async () => {
          const headers = await authHeader();
          const created = await supertest(app).post('/curriculum').set(headers).send({
            name: 'Grade 1',
            subjectsList: [],
            yearsToComplete: 9,
          });

          const response = await supertest(app)
            .post('/curriculum/subject/add')
            .set(headers)
            .send({
              id: created.body.id,
              newSubjectsList: [123],
            });

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 404 when curriculum does not exist', async () => {
          const headers = await authHeader();
          const response = await supertest(app)
            .post('/curriculum/subject/add')
            .set(headers)
            .send({
              id: new Id().value,
              newSubjectsList: [new Id().value],
            });

          expect(response.status).toBe(404);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });

      describe('POST /curriculum/subject/remove', () => {
        it('should return 422 when subjects list is invalid', async () => {
          const headers = await authHeader();
          const created = await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Grade 2',
              subjectsList: [await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });

          const response = await supertest(app)
            .post('/curriculum/subject/remove')
            .set(headers)
            .send({
              id: created.body.id,
              subjectsListToRemove: [123],
            });

          expect(response.status).toBe(422);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });

        it('should return 404 when curriculum does not exist', async () => {
          const headers = await authHeader();
          const response = await supertest(app)
            .post('/curriculum/subject/remove')
            .set(headers)
            .send({
              id: new Id().value,
              subjectsListToRemove: [new Id().value],
            });

          expect(response.status).toBe(404);
          expect(response.body.code).toBeDefined();
          expect(response.body.message).toBeDefined();
        });
      });
    });

    describe('On success', () => {
      describe('GET /curriculums (empty state)', () => {
        it('should return empty array when there are no curriculums', async () => {
          const headers = await authHeader();
          const response = await supertest(app).get('/curriculums').set(headers);

          expect(response.status).toBe(200);
          expect(Array.isArray(response.body)).toBe(true);
          expect(response.body.length).toBe(0);
        });
      });

      describe('POST /curriculum', () => {
        it('should create a curriculum', async () => {
          const headers = await authHeader();
          const response = await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Fundamental I',
              subjectsList: [await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });

          expect(response.status).toBe(201);
          expect(response.body).toBeDefined();
          expect(response.body.id).toBeDefined();
        });
      });

      describe('GET /curriculum/:id', () => {
        it('should find a curriculum by ID', async () => {
          const headers = await authHeader();
          const created = await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Fundamental II',
              subjectsList: [await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });

          const response = await supertest(app)
            .get(`/curriculum/${created.body.id}`)
            .set(headers);

          expect(response.status).toBe(200);
          expect(response.body).toBeDefined();
        });
      });

      describe('GET /curriculums', () => {
        it('should find all curriculums', async () => {
          const headers = await authHeader();

          await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Grade A',
              subjectsList: [await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });
          await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Grade B',
              subjectsList: [await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });

          const response = await supertest(app).get('/curriculums').set(headers);

          expect(response.status).toBe(200);
          expect(Array.isArray(response.body)).toBe(true);
          expect(response.body.length).toBe(2);
        });
      });

      describe('PATCH /curriculum', () => {
        it('should update a curriculum by ID', async () => {
          const headers = await authHeader();
          const created = await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Grade C',
              subjectsList: [await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });

          const response = await supertest(app).patch('/curriculum').set(headers).send({
            id: created.body.id,
            name: 'C updated',
          });

          expect(response.status).toBe(200);
          expect(response.body).toBeDefined();
        });
      });

      describe('DELETE /curriculum/:id', () => {
        it('should delete a curriculum by ID', async () => {
          const headers = await authHeader();
          const created = await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Grade D',
              subjectsList: [await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });

          const response = await supertest(app)
            .delete(`/curriculum/${created.body.id}`)
            .set(headers);

          expect(response.status).toBe(200);
          expect(response.body).toBeDefined();
        });
      });

      describe('POST /curriculum/subject/add', () => {
        it('should add subjects to the curriculum', async () => {
          const headers = await authHeader();
          const created = await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Curriculum E',
              subjectsList: [await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });

          const response = await supertest(app)
            .post('/curriculum/subject/add')
            .set(headers)
            .send({
              id: created.body.id,
              newSubjectsList: [
                await createSubjectFixture(headers),
                await createSubjectFixture(headers),
              ],
            });

          expect(response.status).toBe(200);
          expect(response.body).toBeDefined();
        });
      });

      describe('POST /curriculum/subject/remove', () => {
        it('should remove subjects from the curriculum', async () => {
          const headers = await authHeader();
          const subA = await createSubjectFixture(headers);
          const created = await supertest(app)
            .post('/curriculum')
            .set(headers)
            .send({
              name: 'Curriculum F',
              subjectsList: [subA, await createSubjectFixture(headers)],
              yearsToComplete: 5,
            });

          const response = await supertest(app)
            .post('/curriculum/subject/remove')
            .set(headers)
            .send({
              id: created.body.id,
              subjectsListToRemove: [subA],
            });

          expect(response.status).toBe(200);
          expect(response.body).toBeDefined();
        });
      });
    });
  });
});

describe('FEAT-004 canonical composition through app.ts', () => {
  let app: import('express').Application;
  let access: string;
  let organizationId: string;
  let database: import('@/modules/@shared/infraestructure/memory/memory-database').MemoryDatabase;
  const headers = () => ({ Authorization: 'Bearer ' + access });
  const create = (kind: string, body: object, key = new Id().value) =>
    supertest(app)
      .post('/api/v1/' + kind)
      .set(headers())
      .set('Idempotency-Key', key)
      .send(body);
  const get = (path: string) =>
    supertest(app)
      .get('/api/v1/' + path)
      .set(headers());
  beforeEach(async () => {
    process.env.JWT_SECRET = 'academic-test-secret';
    process.env.ENVIRONMENT = 'development';
    const { createApplication } = await import('@/main/app');
    const application = createApplication();
    app = application.http.getNativeServer();
    database = application.database;
    const org = await supertest(app).post('/registerTenant').send({
      email: 'academic@example.test',
      password: 'Password123!',
      role: 'master',
      cnpj: '12345678000111',
    });
    expect(org.status).toBe(201);
    organizationId = org.body.masterId;
    const login = await supertest(app)
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({
        email: 'academic@example.test',
        password: 'Password123!',
        organizationId: org.body.masterId,
        role: 'master',
      });
    expect(login.status).toBe(201);
    access = login.body.accessToken;
  });
  it('AC-FR-006-01: canonical schemas, envelopes, partial edit, version and creation retry', async () => {
    const key = new Id().value;
    const body = { name: 'A', description: '' };
    const s = await create('subjects', body, key);
    expect(s.status).toBe(201);
    expect(s.body).toMatchObject({
      data: { ...body, state: 'active', version: 1 },
      meta: { version: 1 },
    });
    expect((await create('subjects', body, key)).body).toEqual(s.body);
    expect((await create('subjects', { ...body, name: 'B' }, key)).status).toBe(409);
    const patch = await supertest(app)
      .patch('/api/v1/subjects/' + s.body.data.id)
      .set(headers())
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send({ description: 'Atualizada' });
    expect(patch.status).toBe(200);
    expect(patch.body.meta.version).toBe(2);
    expect((await get('subjects/' + s.body.data.id)).body.data.description).toBe(
      'Atualizada'
    );
  });
  it('AC-FR-006-01/03 PRD/EDGE CASES: canonical curriculum PATCH preserves relations and rejects invalid or stale writes', async () => {
    const subject = await create('subjects', { name: 'Disciplina', description: '' });
    const created = await create('curricula', {
      name: 'Curso',
      yearsToComplete: 1,
      subjectIds: [subject.body.data.id],
    });
    const path = 'curricula/' + created.body.data.id;
    const patch = (body: object, version = 1) =>
      supertest(app)
        .patch('/api/v1/' + path)
        .set(headers())
        .set('Content-Type', 'application/merge-patch+json')
        .set('If-Match', '"' + version + '"')
        .send(body);
    const updated = await patch({ yearsToComplete: 20 });
    expect(updated.status).toBe(200);
    expect(updated.headers.etag).toBe('"2"');
    expect(updated.body).toEqual({
      data: {
        ...created.body.data,
        yearsToComplete: 20,
        version: 2,
      },
      meta: { version: 2 },
    });
    expect((await patch({ name: 'Obsoleto' })).status).toBe(409);
    for (const body of [
      { yearsToComplete: 21 },
      { yearsToComplete: null },
      { name: '' },
      { subjectIds: [] },
    ]) {
      const refused = await patch(body, 2);
      expect(refused.status).toBe(400);
      expect(refused.body.error.code).toBe('BAD_REQUEST');
    }
    expect((await get(path)).body).toEqual(updated.body);
    const renamed = await patch({ name: 'Curso revisado' }, 2);
    expect(renamed.status).toBe(200);
    expect(renamed.headers.etag).toBe('"3"');
    expect(renamed.body.data).toEqual({
      ...updated.body.data,
      name: 'Curso revisado',
      version: 3,
    });
  });
  const remove = (path: string, version = 1) =>
    supertest(app)
      .delete('/api/v1/' + path)
      .set(headers())
      .set('If-Match', '"' + version + '"');
  const edge = (c: string, id: string, version: number, del = false) =>
    supertest(app)
      [del ? 'delete' : 'put']('/api/v1/curricula/' + c + '/subjects/' + id)
      .set(headers())
      .set('If-Match', '"' + version + '"');
  it('AC-FR-006-02/03 D-034: preserve relations, idempotent historical PUT/DELETE, stale version conflicts', async () => {
    const s = await create('subjects', { name: 'Disciplina', description: '' });
    const c = await create('curricula', {
      name: 'Curso',
      yearsToComplete: 1,
      subjectIds: [s.body.data.id],
    });
    const id = c.body.data.id,
      sid = s.body.data.id;
    expect((await remove('subjects/' + sid)).status).toBe(204);
    expect((await get('subjects/' + sid)).body.data.state).toBe('inactive');
    expect((await get('curricula/' + id)).body.data.subjectIds).toEqual([sid]);
    expect((await edge(id, sid, 1)).status).toBe(204);
    expect((await get('curricula/' + id)).body.meta.version).toBe(1);
    expect((await remove('curricula/' + id)).status).toBe(204);
    expect((await edge(id, sid, 2)).status).toBe(204);
    expect((await edge(id, sid, 1)).status).toBe(409);
    expect((await edge(id, sid, 2, true)).status).toBe(204);
    expect((await edge(id, sid, 3, true)).status).toBe(204);
    expect((await edge(id, sid, 2, true)).status).toBe(409);
    expect((await get('curricula/' + id)).body.data).toMatchObject({
      state: 'inactive',
      subjectIds: [],
      version: 3,
    });
    expect((await edge(id, sid, 3)).status).toBe(422);
  });
  it('AC-FR-006-02/03: missing/inactive/mixed/duplicate references never publish a curriculum', async () => {
    const s = await create('subjects', { name: 'Ativa', description: '' });
    const inactiveSubject = await create('subjects', {
      name: 'Inativa',
      description: '',
    });
    await remove('subjects/' + inactiveSubject.body.data.id);
    const before = await get('curricula');
    for (const [subjectIds, status] of [
      [[s.body.data.id, new Id().value], 404],
      [[s.body.data.id, inactiveSubject.body.data.id], 422],
      [[s.body.data.id, s.body.data.id], 400],
    ] as [string[], number][]) {
      expect(
        (await create('curricula', { name: 'Conjunto', yearsToComplete: 20, subjectIds }))
          .status
      ).toBe(status);
      expect((await get('curricula')).body).toEqual(before.body);
    }
    const c = await create('curricula', { name: 'Currículo', yearsToComplete: 2 });
    expect((await edge(c.body.data.id, inactiveSubject.body.data.id, 1)).status).toBe(
      422
    );
    expect((await edge(c.body.data.id, new Id().value, 1)).status).toBe(404);
    await remove('curricula/' + c.body.data.id);
    expect((await edge(c.body.data.id, s.body.data.id, 2)).status).toBe(422);
  });
  it('AC-FR-006-01: schema boundaries, headers and invalid cursors are refused without mutation', async () => {
    for (const body of [
      { name: '', description: '' },
      { name: 'x'.repeat(161), description: '' },
      { name: 'A', description: 'x'.repeat(1001) },
      { name: 'A', description: null },
      { name: 'A', description: '', tenant: new Id().value },
    ])
      expect((await create('subjects', body)).status).toBe(400);
    for (const yearsToComplete of [0, 21, 1.5, '1', null])
      expect((await create('curricula', { name: 'A', yearsToComplete })).status).toBe(
        400
      );
    const s = await create('subjects', {
      name: 'x'.repeat(160),
      description: 'x'.repeat(1000),
    });
    expect(s.status).toBe(201);
    const id = s.body.data.id;
    expect(
      (
        await supertest(app)
          .patch('/api/v1/subjects/' + id)
          .set(headers())
          .set('Content-Type', 'application/merge-patch+json')
          .send({ name: 'B' })
      ).status
    ).toBe(400);
    expect((await remove('subjects/' + id, 2)).status).toBe(409);
    expect((await get('subjects/' + id)).body.meta.version).toBe(1);
    expect((await get('subjects?page[size]=101')).status).toBe(400);
    expect((await get('subjects?page[after]=garbage')).status).toBe(400);
    expect((await get('subjects?state=other')).status).toBe(400);
    expect((await supertest(app).get('/api/v1/subjects')).status).toBe(401);
  });
  it('AC-FR-006-01/02: signed cursors paginate, bind scope/filter, retain inactive resources', async () => {
    const ids: string[] = [];
    for (let n = 0; n < 5; n++)
      ids.push(
        (await create('subjects', { name: 'S' + n, description: '' })).body.data.id
      );
    await remove('subjects/' + ids[0]);
    const seen: string[] = [];
    let next: string | null = null;
    do {
      const page = await get(
        'subjects?page[size]=2' + (next ? '&page[after]=' + encodeURIComponent(next) : '')
      );
      expect(page.status).toBe(200);
      seen.push(...page.body.data.map((e: { id: string }) => e.id));
      next = page.body.page.next;
      if (next)
        expect(
          (await get('subjects?state=active&page[after]=' + encodeURIComponent(next)))
            .status
        ).toBe(400);
    } while (next);
    expect(seen.sort()).toEqual(ids.sort());
    const inactivePage = await get('subjects?state=inactive');
    expect(inactivePage.body.data).toHaveLength(1);
  });
  it('AC-FR-006-02/03: cross-tenant resources are indistinguishable from missing references', async () => {
    const s = await create('subjects', { name: 'Privada', description: '' });
    const firstAccess = access;
    const org = await supertest(app).post('/registerTenant').send({
      email: 'other@example.test',
      password: 'Password123!',
      role: 'master',
      cnpj: '98765432000122',
    });
    const login = await supertest(app)
      .post('/api/v1/auth/sessions')
      .set('Origin', 'http://localhost:4200')
      .send({
        email: 'other@example.test',
        password: 'Password123!',
        organizationId: org.body.masterId,
        role: 'master',
      });
    access = login.body.accessToken;
    expect((await get('subjects/' + s.body.data.id)).status).toBe(404);
    expect(
      (
        await create('curricula', {
          name: 'Externo',
          yearsToComplete: 1,
          subjectIds: [s.body.data.id],
        })
      ).status
    ).toBe(404);
    expect((await get('curricula')).body.data).toEqual([]);
    access = firstAccess;
    expect((await get('subjects/' + s.body.data.id)).body.data.name).toBe('Privada');
  });
  it('AC-FR-006-03 D-034: concurrent deactivation and new association serialize without an inactive new edge', async () => {
    const s = await create('subjects', { name: 'Concorrente', description: '' });
    const c = await create('curricula', { name: 'Curso', yearsToComplete: 1 });
    const results = await Promise.all([
      remove('subjects/' + s.body.data.id),
      edge(c.body.data.id, s.body.data.id, 1),
    ]);
    expect(results[0].status).toBe(204);
    expect([204, 422]).toContain(results[1].status);
    const curriculum = await get('curricula/' + c.body.data.id);
    expect(curriculum.body.data.subjectIds).toEqual(
      results[1].status === 204 ? [s.body.data.id] : []
    );
    expect(
      (await edge(c.body.data.id, s.body.data.id, curriculum.body.meta.version)).status
    ).toBe(results[1].status === 204 ? 204 : 422);
  });

  it('AC-FR-006-01/02: contextual master/admin maintain, teacher/student read, worker is refused', async () => {
    const s = await create('subjects', { name: 'Institucional', description: '' });
    const masterAccess = access;
    const person = {
      name: { firstName: 'Pessoa', lastName: 'Teste' },
      birthday: '1990-01-30',
      address: {
        street: 'Rua Escola',
        avenue: 'Centro',
        city: 'São Paulo',
        zip: '01001000',
        number: 12,
        state: 'SP',
      },
    };
    for (const role of ['administrator', 'teacher', 'student', 'worker']) {
      const email = role + '@example.test';
      const registration = await provisionLegacyRole(
        supertest(app),
        access,
        {
          mode: 'complete',
          role,
          credential: { email, initialPassword: 'Password123!' },
          person,
          profile:
            role === 'student'
              ? { paymentYear: 1200 }
              : {
                  salary: { amount: 3000 },
                  ...(role === 'teacher' || role === 'administrator'
                    ? { graduation: 'Matemática' }
                    : {}),
                  ...(role === 'teacher' ? { academicTitle: 'Mestrado' } : {}),
                },
        },
        new Id().value
      );
      expect(registration.status).toBe(201);
      const login = await supertest(app)
        .post('/api/v1/auth/sessions')
        .set('Origin', 'http://localhost:4200')
        .send({ email, password: 'Password123!', organizationId, role });
      expect(login.status).toBe(201);
      access = login.body.accessToken;
      const read = await get('subjects/' + s.body.data.id);
      expect(read.status).toBe(role === 'worker' ? 403 : 200);
      expect(
        (await create('subjects', { name: 'Tentativa', description: '' })).status
      ).toBe(role === 'administrator' ? 201 : 403);
      expect((await remove('subjects/' + s.body.data.id)).status).toBe(
        role === 'administrator' ? 204 : 403
      );
      access = masterAccess;
    }
  });
  it('AC-FR-006-03: failure after repository staging rolls back entity/version and permits safe keyed retry', async () => {
    const original = MemoryCurriculumRepository.prototype.create;
    const spy = jest
      .spyOn(MemoryCurriculumRepository.prototype, 'create')
      .mockImplementationOnce(async function (
        this: MemoryCurriculumRepository,
        tenant,
        entity
      ) {
        await original.call(this, tenant, entity);
        throw new Error('synthetic publication failure');
      });
    const key = new Id().value;
    const body = { name: 'Atômico', yearsToComplete: 1 };
    try {
      const failed = await create('curricula', body, key);
      expect(failed.status).toBe(500);
      expect(failed.body.error.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(failed.body)).not.toContain('synthetic');
      expect((await get('curricula')).body.data).toEqual([]);
      const retry = await create('curricula', body, key);
      expect(retry.status).toBe(201);
      expect(retry.body.meta.version).toBe(1);
      expect((await get('curricula')).body.data).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
  it('AC-FR-006-01/03: legacy and canonical adapters share records, versions and historical removal', async () => {
    const s = await create('subjects', { name: 'Legado', description: '' });
    const c = await create('curricula', {
      name: 'Curso',
      yearsToComplete: 1,
      subjectIds: [s.body.data.id],
    });
    await remove('subjects/' + s.body.data.id);
    const legacy = await supertest(app)
      .post('/curriculum/subject/remove')
      .set(headers())
      .send({ id: c.body.data.id, subjectsListToRemove: [s.body.data.id] });
    expect(legacy.status).toBe(200);
    const current = await get('curricula/' + c.body.data.id);
    expect(current.body.data.subjectIds).toEqual([]);
    expect(current.body.meta.version).toBe(2);
  });
  it('AC-FR-006-01/03: malformed JSON returns safe canonical error envelopes without mutation', async () => {
    const subject = await create('subjects', { name: 'Intacta', description: '' });
    const post = await supertest(app)
      .post('/api/v1/subjects')
      .set(headers())
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', new Id().value)
      .send('{');
    const patch = await supertest(app)
      .patch('/api/v1/subjects/' + subject.body.data.id)
      .set(headers())
      .set('Content-Type', 'application/merge-patch+json')
      .set('If-Match', '"1"')
      .send('{');
    for (const result of [post, patch]) {
      expect(result.status).toBe(400);
      expect(result.body.error).toMatchObject({
        code: 'BAD_REQUEST',
        requestId: expect.any(String),
      });
      expect(result.headers['content-type']).toContain('application/json');
      expect(result.text).not.toContain('<!DOCTYPE');
    }
    expect((await get('subjects')).body.data).toHaveLength(1);
    expect((await get('subjects/' + subject.body.data.id)).body.meta.version).toBe(1);
  });
  it('AC-FR-006-03 REGRESSION: association removal retains functional audit with the relationship version, including legacy adapter', async () => {
    const s = await create('subjects', { name: 'History subject', description: '' });
    const c = await create('curricula', {
      name: 'History course',
      yearsToComplete: 1,
      subjectIds: [s.body.data.id],
    });
    const id = c.body.data.id;
    const sid = s.body.data.id;
    const removals = () =>
      database.collection<
        import('@/modules/subject-curriculum-management/application/gateway/academic-history.gateway').CurriculumSubjectRemoval[]
      >('academic.curriculum.removals', () => []);
    expect((await edge(id, sid, 1, true)).status).toBe(204);
    expect(removals()).toEqual([
      {
        organizationId,
        curriculumId: id,
        subjectId: sid,
        actor: { email: 'academic@example.test', role: 'master' },
        previousVersion: 1,
        version: 2,
        removedAt: expect.any(String),
      },
    ]);
    expect((await edge(id, sid, 2, true)).status).toBe(204);
    expect((await edge(id, sid, 1, true)).status).toBe(409);
    expect(removals()).toHaveLength(1);
    expect((await edge(id, sid, 2)).status).toBe(204);
    const response = await supertest(app)
      .post('/curriculum/subject/remove')
      .set(headers())
      .send({ id, subjectsListToRemove: [sid] });
    expect(response.status).toBe(200);
    expect(removals()[1]).toMatchObject({
      previousVersion: 3,
      version: 4,
      curriculumId: id,
      subjectId: sid,
    });
    expect((await get('subjects/' + sid)).body.data.state).toBe('active');
    expect((await get('curricula/' + id)).body.data.subjectIds).toEqual([]);
  });
  it('AC-FR-006-01 EDGE CASES: lifecycle filter rejects array/object values instead of coercing them', async () => {
    const s = await create('subjects', { name: 'Filter retained', description: '' });
    for (const kind of ['subjects', 'curricula']) {
      for (const query of [
        'state[]=active',
        'state[unexpected]=active',
        'state=active&state=inactive',
      ]) {
        const response = await get(kind + '?' + query);
        expect(response.status).toBe(400);
        expect(response.body.error).toMatchObject({
          code: 'BAD_REQUEST',
          requestId: expect.any(String),
        });
      }
    }
    expect((await get('subjects')).body.data).toEqual([s.body.data]);
  });
  it('AC-FR-006-03 EDGE CASES: failed history storage discards removal and version in both adapters', async () => {
    const s = await create('subjects', { name: 'Unchanged subject', description: '' });
    const c = await create('curricula', {
      name: 'Unchanged course',
      yearsToComplete: 1,
      subjectIds: [s.body.data.id],
    });
    const original = MemoryAcademicHistory.prototype.recordRemoval;
    const storage = jest.spyOn(MemoryAcademicHistory.prototype, 'recordRemoval');
    try {
      for (const legacy of [false, true]) {
        storage.mockImplementationOnce(function (this: MemoryAcademicHistory, entry) {
          original.call(this, entry);
          throw new Error('synthetic history storage failure');
        });
        const response = legacy
          ? await supertest(app)
              .post('/curriculum/subject/remove')
              .set(headers())
              .send({ id: c.body.data.id, subjectsListToRemove: [s.body.data.id] })
          : await edge(c.body.data.id, s.body.data.id, 1, true);
        expect(response.status).toBe(500);
        expect(JSON.stringify(response.body)).not.toContain('synthetic');
        expect((await get('curricula/' + c.body.data.id)).body).toEqual(c.body);
        expect(database.collection('academic.curriculum.removals', () => [])).toEqual([]);
      }
      expect((await edge(c.body.data.id, s.body.data.id, 1, true)).status).toBe(204);
      expect(database.collection('academic.curriculum.removals', () => [])).toHaveLength(
        1
      );
    } finally {
      storage.mockRestore();
    }
  });
});
