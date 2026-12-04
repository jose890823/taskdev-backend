import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { API_KEY_ACTIVE_LIMIT_RANGE } from '../api-key.constants';

const { min, max } = API_KEY_ACTIVE_LIMIT_RANGE;
const rangeMessage = `Debe ser un numero entero entre ${min} y ${max}`;

export class UpdateApiKeyLimitsDto {
  @ApiProperty({
    example: 100,
    minimum: min,
    maximum: max,
    description: 'Active keys per user across all projects',
  })
  @IsInt({ message: rangeMessage })
  @Min(min, { message: rangeMessage })
  @Max(max, { message: rangeMessage })
  maxActivePerUser: number;

  @ApiProperty({
    example: 3,
    minimum: min,
    maximum: max,
    description: 'Active keys per user in one project',
  })
  @IsInt({ message: rangeMessage })
  @Min(min, { message: rangeMessage })
  @Max(max, { message: rangeMessage })
  maxActivePerUserProject: number;

  @ApiProperty({
    example: 50,
    minimum: min,
    maximum: max,
    description: 'Active keys per project, all users together',
  })
  @IsInt({ message: rangeMessage })
  @Min(min, { message: rangeMessage })
  @Max(max, { message: rangeMessage })
  maxActivePerProject: number;
}
