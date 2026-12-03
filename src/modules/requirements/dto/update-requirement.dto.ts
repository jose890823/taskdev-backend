import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { TaskPriority } from '../../tasks/entities/task.entity';
import {
  RequirementStatus,
  RequirementType,
} from '../entities/requirement.entity';

/** Non-nullable fields reject null; nullable fields accept null to clear. */
const isPresent = (value: unknown) => value !== undefined;

export class UpdateRequirementDto {
  @ApiPropertyOptional({ example: 'RF-12', description: 'Nuevo codigo' })
  @ValidateIf((o: UpdateRequirementDto) => isPresent(o.code))
  @IsNotEmpty({ message: 'El codigo no puede estar vacio' })
  @IsString({ message: 'El codigo debe ser texto' })
  @MaxLength(30, { message: 'El codigo no puede superar 30 caracteres' })
  code?: string;

  @ApiPropertyOptional({
    enum: RequirementType,
    example: RequirementType.NON_FUNCTIONAL,
    description: 'Tipo del requisito',
  })
  @ValidateIf((o: UpdateRequirementDto) => isPresent(o.type))
  @IsEnum(RequirementType, {
    message: 'El tipo debe ser functional o non_functional',
  })
  type?: RequirementType;

  @ApiPropertyOptional({ example: 'Titulo actualizado', description: 'Titulo' })
  @ValidateIf((o: UpdateRequirementDto) => isPresent(o.title))
  @IsNotEmpty({ message: 'El titulo no puede estar vacio' })
  @IsString({ message: 'El titulo debe ser texto' })
  @Matches(/\S/, { message: 'El titulo no puede estar vacio' })
  @MaxLength(500, { message: 'El titulo no puede superar 500 caracteres' })
  title?: string;

  @ApiPropertyOptional({
    example: 'Descripcion actualizada',
    description: 'Descripcion (null para borrarla)',
    nullable: true,
  })
  @IsOptional()
  @IsString({ message: 'La descripcion debe ser texto' })
  description?: string | null;

  @ApiPropertyOptional({
    example: '- Criterio actualizado',
    description: 'Criterios de aceptacion (null para borrarlos)',
    nullable: true,
  })
  @IsOptional()
  @IsString({ message: 'Los criterios de aceptacion deben ser texto' })
  acceptanceCriteria?: string | null;

  @ApiPropertyOptional({
    enum: TaskPriority,
    example: TaskPriority.HIGH,
    description: 'Prioridad',
  })
  @ValidateIf((o: UpdateRequirementDto) => isPresent(o.priority))
  @IsEnum(TaskPriority, { message: 'La prioridad no es valida' })
  priority?: TaskPriority;

  @ApiPropertyOptional({
    enum: RequirementStatus,
    example: RequirementStatus.DONE,
    description: 'Estado. done se marca a mano tras verificar los criterios',
  })
  @ValidateIf((o: UpdateRequirementDto) => isPresent(o.status))
  @IsEnum(RequirementStatus, { message: 'El estado no es valido' })
  status?: RequirementStatus;

  @ApiPropertyOptional({
    example: '3f1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
    description: 'Modulo del mismo proyecto (null para quitarlo)',
    nullable: true,
  })
  @IsOptional()
  @IsUUID('4', { message: 'El moduleId debe ser un UUID valido' })
  moduleId?: string | null;

  @ApiPropertyOptional({ example: 2, description: 'Posicion manual' })
  @ValidateIf((o: UpdateRequirementDto) => isPresent(o.position))
  @IsInt({ message: 'La posicion debe ser un entero' })
  @Min(0, { message: 'La posicion no puede ser negativa' })
  position?: number;
}
