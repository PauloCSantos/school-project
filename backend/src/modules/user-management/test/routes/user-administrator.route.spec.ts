import { RoleUsersEnum } from '@/modules/@shared/enums/enums';
import type { Application } from 'express';
import type { HttpRequest } from '@/modules/@shared/infraestructure/http/http.interface';
import AuthUserMiddleware from '@/modules/@shared/application/middleware/authUser.middleware';
import Id from '@/modules/@shared/domain/value-object/id.value-object';
import supertest from 'supertest';
import { ExpressAdapter } from '@/modules/@shared/infraestructure/http/express.adapter';
import { UserAdministratorController } from '../../interface/controller/administrator.controller';
import { UserAdministratorRoute } from '../../interface/route/administrator.route';

describe('UserAdministratorRoute with ExpressAdapter', () => {
  let http: ExpressAdapter;
  let app: Application;
  let userAdministratorController: jest.Mocked<UserAdministratorController>;
  let middleware: AuthUserMiddleware;

  const mockAdministratorData = {
    id: new Id().value,
    name: {
      fullName: 'John David Doe',
      shortName: 'John D D',
    },
    address: {
      street: 'Street A',
      city: 'City A',
      zip: '111111-111',
      number: 1,
      avenue: 'Avenue A',
      state: 'State A',
    },
    email: 'teste1@test.com',
    birthday: new Date('1995-11-12T00:00:00.000Z'),
    salary: 'R$:2500',
    graduation: 'Math',
  };

  const mockAdministratorData2 = {
    id: new Id().value,
    name: {
      fullName: 'Marie Jane Doe',
      shortName: 'Marie J D',
    },
    address: {
      street: 'Street B',
      city: 'City B',
      zip: '111111-111',
      number: 2,
      avenue: 'Avenue B',
      state: 'State B',
    },
    email: 'teste2@test.com',
    birthday: new Date('1995-11-12T00:00:00.000Z'),
    salary: 'R$:3000',
    graduation: 'Computer Science',
  };

  beforeEach(() => {
    http = new ExpressAdapter();
    app = http.getNativeServer();

    userAdministratorController = {
      create: jest.fn(),
      find: jest.fn(),
      findAll: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    } as unknown as jest.Mocked<UserAdministratorController>;

    middleware = {
      handle: jest.fn((_request: HttpRequest, next: () => Promise<unknown>) => {
        _request.tokenData = {
          email: 'user@example.com',
          role: RoleUsersEnum.ADMINISTRATOR,
          masterId: 'validId',
        };
        return next();
      }),
    } as unknown as AuthUserMiddleware;

    new UserAdministratorRoute(userAdministratorController, http, middleware).routes();
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('success', () => {
    it('should find all administrators', async () => {
      userAdministratorController.findAll.mockResolvedValue([
        mockAdministratorData,
        mockAdministratorData2,
      ]);

      const response = await supertest(app).get(
        '/users-administrator?quantity=2&offset=0'
      );

      expect(response.statusCode).toBe(200);
      expect(userAdministratorController.findAll).toHaveBeenCalled();
      expect(response.body).toEqual(expect.any(Array));
      expect(response.body.length).toBe(2);
    });

    it('should create an administrator', async () => {
      const date = new Date().toISOString();
      const payload = {
        name: {
          firstName: 'John',
          lastName: 'Doe',
        },
        address: {
          street: 'Street A',
          city: 'City A',
          zip: '111111-111',
          number: 1,
          avenue: 'Avenue A',
          state: 'State A',
        },
        salary: {
          salary: 5000,
        },
        birthday: date,
        email: 'teste1@test.com',
        graduation: 'Math',
        creationMode: 'full',
      };
      const createdId = new Id().value;
      userAdministratorController.create.mockResolvedValue({ id: createdId });

      const response = await supertest(app).post('/user-administrator').send(payload);

      expect(response.statusCode).toBe(201);
      expect(userAdministratorController.create).toHaveBeenCalledWith(
        payload,
        expect.objectContaining({
          email: expect.any(String),
          role: expect.any(String),
          masterId: expect.any(String),
        })
      );
      expect(response.body).toEqual({ id: createdId });
    });

    it('should find an administrator by ID', async () => {
      const id = new Id().value;
      userAdministratorController.find.mockResolvedValue({
        ...mockAdministratorData,
        id,
      });

      const response = await supertest(app).get(`/user-administrator/${id}`);

      expect(response.statusCode).toBe(200);
      expect(userAdministratorController.find).toHaveBeenCalledWith(
        { id },
        expect.objectContaining({
          email: expect.any(String),
          role: expect.any(String),
          masterId: expect.any(String),
        })
      );
      expect(response.body).toEqual({
        ...mockAdministratorData,
        id,
        birthday: mockAdministratorData.birthday.toISOString(),
      });
    });

    it('should update an administrator by ID', async () => {
      const id = new Id().value;
      const payload = {
        id,
        address: {
          street: 'Updated Street',
          city: 'City A',
          zip: '111111-111',
          number: 1,
          avenue: 'Avenue A',
          state: 'State A',
        },
      };
      userAdministratorController.update.mockResolvedValue({
        ...mockAdministratorData,
        ...payload,
        address: {
          ...mockAdministratorData.address,
          ...payload.address,
        },
      });

      const response = await supertest(app).patch(`/user-administrator`).send(payload);

      expect(response.statusCode).toBe(200);
      expect(userAdministratorController.update).toHaveBeenCalledWith(
        payload,
        expect.objectContaining({
          email: expect.any(String),
          role: expect.any(String),
          masterId: expect.any(String),
        })
      );
      expect(response.body).toEqual({
        ...mockAdministratorData,
        ...payload,
        address: {
          ...mockAdministratorData.address,
          ...payload.address,
        },
        birthday: mockAdministratorData.birthday.toISOString(),
      });
    });

    it('should delete an administrator by ID', async () => {
      userAdministratorController.delete.mockResolvedValue({
        message: 'Operation completed successfully',
      });
      const id = new Id().value;
      const response = await supertest(app).delete(`/user-administrator/${id}`);

      expect(response.statusCode).toBe(200);
      expect(userAdministratorController.delete).toHaveBeenCalledWith(
        { id },
        expect.objectContaining({
          email: expect.any(String),
          role: expect.any(String),
          masterId: expect.any(String),
        })
      );
      expect(response.body).toEqual({
        message: 'Operation completed successfully',
      });
    });
  });

  describe('failure', () => {
    it('should return 422 for invalid id on find', async () => {
      const response = await supertest(app).get('/user-administrator/invalid-id');

      expect(response.statusCode).toBe(422);
      expect(userAdministratorController.find).not.toHaveBeenCalled();
      expect(response.body).toEqual({
        code: expect.any(String),
        message: expect.any(String),
        details: expect.any(Object),
      });
    });

    it('should return 404 when administrator is not found', async () => {
      userAdministratorController.find.mockResolvedValue(null);
      const id = new Id().value;

      const response = await supertest(app).get(`/user-administrator/${id}`);

      expect(response.statusCode).toBe(404);
      expect(response.body).toEqual({
        code: expect.any(String),
        message: expect.any(String),
        details: expect.any(Object),
      });
    });

    it('should return 400 for invalid id on update', async () => {
      const response = await supertest(app).patch('/user-administrator').send({});

      expect(response.statusCode).toBe(400);
      expect(userAdministratorController.update).not.toHaveBeenCalled();
      expect(response.body).toEqual({
        code: expect.any(String),
        message: expect.any(String),
      });
    });

    it('should return 422 for invalid id on delete', async () => {
      const response = await supertest(app).delete('/user-administrator/invalid-id');

      expect(response.statusCode).toBe(422);
      expect(userAdministratorController.delete).not.toHaveBeenCalled();
      expect(response.body).toEqual({
        code: expect.any(String),
        message: expect.any(String),
        details: expect.any(Object),
      });
    });

    it('should return 400 for invalid payload on create', async () => {
      const response = await supertest(app).post('/user-administrator').send({});

      expect(response.statusCode).toBe(400);
      expect(userAdministratorController.create).not.toHaveBeenCalled();
      expect(response.body).toEqual({
        code: expect.any(String),
        message: expect.any(String),
        details: expect.any(Object),
      });
    });
  });
});
