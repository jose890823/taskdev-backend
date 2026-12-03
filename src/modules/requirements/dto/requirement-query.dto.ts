import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import {
  RequirementStatus,
  RequirementType,
} from '../entities/requirement.entity';

export const REQUIREMENT_NO_MODULE = 'none';

export class RequirementQueryDto {
  @ApiPropertyOptional({
    description:
      'Proyecto ligado a la API key (solo para autenticacion por API key)',
    example: '68744547-3147-4d43-b498-d7e767893b10',
  })
  @IsOptional()
  @IsUUID('4', { message: 'El projectId debe ser un UUID valido' })
  projectId?: string;

  @ApiPropertyOptional({
    enum: RequirementType,
    description: 'Filtrar por tipo',
    example: RequirementType.FUNCTIONAL,
  })
  @IsOptional()
  @IsEnum(RequirementType, { message: 'El tipo no es valido' })
  type?: RequirementType;

  @ApiPropertyOptional({
    enum: RequirementStatus,
    description: 'Filtrar por estado',
    example: RequirementStatus.ACTIVE,
  })
  @IsOptional()
  @IsEnum(RequirementStatus, { message: 'El estado no es valido' })
  status?: RequirementStatus;

  @ApiPropertyOptional({
    description: `UUID del modulo, o "${REQUIREMENT_NO_MODULE}" para requisitos sin modulo`,
    example: REQUIREMENT_NO_MODULE,
  })
  @IsOptional()
  @ValidateIf((o: RequirementQueryDto) => o.moduleId !== REQUIREMENT_NO_MODULE)
  @IsUUID('4', {
    message: `El moduleId debe ser un UUID valido o "${REQUIREMENT_NO_MODULE}"`,
  })
  moduleId?: string;

  @ApiPropertyOptional({
    description:
      'Progreso minimo (0-100). Excluye los requisitos sin tareas vinculadas',
    example: 50,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'minProgress debe ser un entero' })
  @Min(0, { message: 'minProgress debe estar entre 0 y 100' })
  @Max(100, { message: 'minProgress debe estar entre 0 y 100' })
  minProgress?: number;

  @ApiPropertyOptional({
    description:
      'Progreso maximo (0-100). Excluye los requisitos sin tareas vinculadas',
    example: 99,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'maxProgress debe ser un entero' })
  @Min(0, { message: 'maxProgress debe estar entre 0 y 100' })
  @Max(100, { message: 'maxProgress debe estar entre 0 y 100' })
  maxProgress?: number;

  @ApiPropertyOptional({
    description: 'true: solo con tareas vinculadas; false: solo sin tareas',
    example: true,
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    value === 'true' ? true : value === 'false' ? false : value,
  )
  @IsBoolean({ message: 'hasTasks debe ser true o false' })
  hasTasks?: boolean;

  @ApiPropertyOptional({
    description: 'Buscar en codigo y titulo',
    example: 'factura',
  })
  @IsOptional()
  @IsString({ message: 'La busqueda debe ser texto' })
  @MaxLength(200, { message: 'La busqueda no puede superar 200 caracteres' })
  search?: string;
}
