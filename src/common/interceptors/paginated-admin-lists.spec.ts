import { ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { ResponseInterceptor } from './response.interceptor';
import { SecurityAdminController } from '../../modules/security/security-admin.controller';
import { JobsAdminController } from '../../modules/jobs/jobs-admin.controller';
import { I18nAdminController } from '../../modules/i18n/i18n-admin.controller';
import { WebhooksAdminController } from '../../modules/webhooks/webhooks-admin.controller';

/**
 * The admin's paginated lists, as the client receives them: the list in
 * `data` and the pagination beside it, never `data.data`.
 */
describe('paginated admin lists', () => {
  const page = {
    data: [{ id: 'x1' }],
    pagination: { total: 1, page: 1, limit: 10, totalPages: 1 },
  };
  const service = () => jest.fn().mockResolvedValue(page);

  async function sent(result: unknown) {
    const context = {
      switchToHttp: () => ({ getRequest: () => ({ url: '/api/list' }) }),
    } as unknown as ExecutionContext;
    return (await lastValueFrom(
      new ResponseInterceptor().intercept(context, {
        handle: () => of(result),
      }),
    )) as unknown as Record<string, unknown>;
  }

  function expectFlat(body: Record<string, unknown>) {
    expect(body.success).toBe(true);
    expect(body.data).toEqual(page.data);
    expect(body.pagination).toEqual(page.pagination);
  }

  it('security events', async () => {
    const findAll = service();
    const c = new SecurityAdminController(
      { findAll } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    expectFlat(await sent(await c.getEvents({} as never)));
  });

  it('security alerts', async () => {
    const findAll = service();
    const c = new SecurityAdminController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { findAll } as never,
    );
    expectFlat(await sent(await c.getAlerts('open', undefined, 10, 20)));
    expect(findAll).toHaveBeenCalledWith({
      status: 'open',
      severity: undefined,
      limit: 10,
      offset: 20,
    });
  });

  it('job executions', async () => {
    const c = new JobsAdminController({ getExecutions: service() } as never);
    expectFlat(await sent(await c.getExecutions({} as never)));
  });

  it('translations', async () => {
    const c = new I18nAdminController({ findAll: service() } as never);
    expectFlat(await sent(await c.findAll({} as never)));
  });

  it('webhook events', async () => {
    const c = new WebhooksAdminController({ getEvents: service() } as never);
    expectFlat(await sent(await c.getEvents({} as never)));
  });
});
