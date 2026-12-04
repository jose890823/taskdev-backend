import { ApiKeyLimitsService } from './api-key-limits.service';
import { API_KEY_LIMITS } from './api-key.constants';

describe('ApiKeyLimitsService', () => {
  const repository = {
    findOne: jest.fn(),
    save: jest.fn(),
    create: jest.fn((value) => value),
  };
  let service: ApiKeyLimitsService;

  const defaults = {
    maxActivePerUser: API_KEY_LIMITS.maxActivePerUser,
    maxActivePerUserProject: API_KEY_LIMITS.maxActivePerUserProject,
    maxActivePerProject: API_KEY_LIMITS.maxActivePerProject,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ApiKeyLimitsService(repository as never);
  });

  it('uses the code defaults while no limits were saved', async () => {
    repository.findOne.mockResolvedValue(null);

    await expect(service.getActiveLimits()).resolves.toEqual(defaults);
    expect(defaults.maxActivePerUser).toBe(100);
  });

  it('uses the saved limits once a super admin changed them', async () => {
    repository.findOne.mockResolvedValue({
      id: 1,
      maxActivePerUser: 40,
      maxActivePerUserProject: 5,
      maxActivePerProject: 80,
      updatedById: 'admin-1',
      updatedAt: new Date(),
    });

    await expect(service.getActiveLimits()).resolves.toEqual({
      maxActivePerUser: 40,
      maxActivePerUserProject: 5,
      maxActivePerProject: 80,
    });
  });

  it('falls back to the defaults when the settings table cannot be read', async () => {
    repository.findOne.mockRejectedValue(
      new Error('relation "api_key_limit_settings" does not exist'),
    );

    await expect(service.getActiveLimits()).resolves.toEqual(defaults);
  });

  it('saves the single settings row with the actor and returns limits with defaults', async () => {
    const saved = {
      id: 1,
      maxActivePerUser: 200,
      maxActivePerUserProject: 4,
      maxActivePerProject: 60,
      updatedById: 'admin-1',
      updatedAt: new Date('2026-12-04T10:00:00Z'),
    };
    repository.save.mockResolvedValue(saved);
    repository.findOne.mockResolvedValue(saved);

    const view = await service.update(
      {
        maxActivePerUser: 200,
        maxActivePerUserProject: 4,
        maxActivePerProject: 60,
      },
      'admin-1',
    );

    expect(repository.save).toHaveBeenCalledWith({
      id: 1,
      maxActivePerUser: 200,
      maxActivePerUserProject: 4,
      maxActivePerProject: 60,
      updatedById: 'admin-1',
    });
    expect(view).toEqual({
      maxActivePerUser: 200,
      maxActivePerUserProject: 4,
      maxActivePerProject: 60,
      defaults,
      updatedAt: saved.updatedAt,
    });
  });
});
