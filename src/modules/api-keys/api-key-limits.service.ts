import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { API_KEY_LIMITS, ApiKeyActiveLimits } from './api-key.constants';
import { ApiKeyLimitSettings } from './entities/api-key-limit-settings.entity';
import { UpdateApiKeyLimitsDto } from './dto/update-api-key-limits.dto';

const SETTINGS_ROW_ID = 1;

export interface ApiKeyLimitsView extends ApiKeyActiveLimits {
  defaults: ApiKeyActiveLimits;
  updatedAt: Date | null;
}

/** Reads and saves the active-key limits a super admin can edit. */
@Injectable()
export class ApiKeyLimitsService {
  private readonly logger = new Logger(ApiKeyLimitsService.name);

  constructor(
    @InjectRepository(ApiKeyLimitSettings)
    private readonly settingsRepository: Repository<ApiKeyLimitSettings>,
  ) {}

  /** Limits in force: the saved row, or the code defaults when there is none. */
  async getActiveLimits(): Promise<ApiKeyActiveLimits> {
    const row = await this.findRow();
    return row ? pickLimits(row) : defaultLimits();
  }

  async getView(): Promise<ApiKeyLimitsView> {
    const row = await this.findRow();
    return {
      ...(row ? pickLimits(row) : defaultLimits()),
      defaults: defaultLimits(),
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async update(
    dto: UpdateApiKeyLimitsDto,
    actorId: string,
  ): Promise<ApiKeyLimitsView> {
    await this.settingsRepository.save(
      this.settingsRepository.create({
        id: SETTINGS_ROW_ID,
        maxActivePerUser: dto.maxActivePerUser,
        maxActivePerUserProject: dto.maxActivePerUserProject,
        maxActivePerProject: dto.maxActivePerProject,
        updatedById: actorId,
      }),
    );
    return this.getView();
  }

  private async findRow(): Promise<ApiKeyLimitSettings | null> {
    try {
      return await this.settingsRepository.findOne({
        where: { id: SETTINGS_ROW_ID },
      });
    } catch (error) {
      // A missing table (migration not run yet) must not block key management.
      this.logger.warn(
        `Using default API key limits: ${(error as Error).message}`,
      );
      return null;
    }
  }
}

function defaultLimits(): ApiKeyActiveLimits {
  return {
    maxActivePerUser: API_KEY_LIMITS.maxActivePerUser,
    maxActivePerUserProject: API_KEY_LIMITS.maxActivePerUserProject,
    maxActivePerProject: API_KEY_LIMITS.maxActivePerProject,
  };
}

function pickLimits(row: ApiKeyLimitSettings): ApiKeyActiveLimits {
  return {
    maxActivePerUser: row.maxActivePerUser,
    maxActivePerUserProject: row.maxActivePerUserProject,
    maxActivePerProject: row.maxActivePerProject,
  };
}
