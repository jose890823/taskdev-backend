import { ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { ResponseInterceptor } from '../../common/interceptors/response.interceptor';
import { UsersAdminController } from './users-admin.controller';
import { UsersService } from './services/users.service';
import { UserActivityService } from './services/user-activity.service';

describe('UsersAdminController', () => {
  const page = {
    data: [{ id: 'u1', email: 'a@x.com' }],
    pagination: { total: 1, page: 1, limit: 10, totalPages: 1 },
  };
  const usersService = { findAll: jest.fn().mockResolvedValue(page) };
  const controller = new UsersAdminController(
    usersService as unknown as UsersService,
    {} as UserActivityService,
  );

  /** What the client receives: the handler's result through the global interceptor. */
  async function sent(result: unknown) {
    const context = {
      switchToHttp: () => ({
        getRequest: () => ({ url: '/api/users/admin/all' }),
      }),
    } as unknown as ExecutionContext;
    return lastValueFrom(
      new ResponseInterceptor().intercept(context, {
        handle: () => of(result),
      }),
    );
  }

  it('lists users with the list in data and the pagination beside it', async () => {
    const body = (await sent(
      await controller.getAllUsers({}),
    )) as unknown as Record<string, unknown>;

    expect(body.success).toBe(true);
    expect(body.data).toEqual(page.data);
    expect(body.pagination).toEqual(page.pagination);
    expect(usersService.findAll).toHaveBeenCalledWith({});
  });
});
