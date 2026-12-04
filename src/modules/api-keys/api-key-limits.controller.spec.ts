import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { ApiKeyLimitsController } from './api-key-limits.controller';
import { UserRole } from '../auth/entities/user.entity';
import { UpdateApiKeyLimitsDto } from './dto/update-api-key-limits.dto';

describe('ApiKeyLimitsController', () => {
  it('is reserved to super admins', () => {
    const roles = Reflect.getMetadataKeys(ApiKeyLimitsController)
      .map((key) => Reflect.getMetadata(key, ApiKeyLimitsController))
      .find(
        (value) => Array.isArray(value) && value.includes(UserRole.SUPER_ADMIN),
      );
    expect(roles).toEqual([UserRole.SUPER_ADMIN]);
  });

  it.each([0, 1001, 2.5])('rejects a limit of %p', async (value) => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    await expect(
      pipe.transform(
        {
          maxActivePerUser: value,
          maxActivePerUserProject: 3,
          maxActivePerProject: 50,
        },
        { type: 'body', metatype: UpdateApiKeyLimitsDto },
      ),
    ).rejects.toBeDefined();
  });

  it('accepts limits inside the allowed range', async () => {
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    await expect(
      pipe.transform(
        {
          maxActivePerUser: 100,
          maxActivePerUserProject: 3,
          maxActivePerProject: 50,
        },
        { type: 'body', metatype: UpdateApiKeyLimitsDto },
      ),
    ).resolves.toBeInstanceOf(UpdateApiKeyLimitsDto);
  });
});
