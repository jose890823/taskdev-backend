import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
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
} from 'class-validator';
import { TaskPriority } from '../../tasks/entities/task.entity';
import {
  RequirementStatus,
  RequirementType,
} from '../entities/requirement.entity';

export class CreateRequirementDto {
  @ApiPropertyOptional({
    example: 'RF-11',
    description:
      'Codigo unico en el proyecto (se guarda en mayusculas). Si se omite se genera el siguiente RF-NN o RNF-NN segun el tipo',
    maxLength: 30,
  })
  @IsOptional()
  @IsString({ message: 'El codigo debe ser texto' })
  @MaxLength(30, { message: 'El codigo no puede superar 30 caracteres' })
  code?: string;

  @ApiProperty({
    enum: RequirementType,
    example: RequirementType.FUNCTIONAL,
    description: 'functional (RF) o non_functional (RNF)',
  })
  @IsNotEmpty({ message: 'El tipo es obligatorio' })
  @IsEnum(RequirementType, {
    message: 'El tipo debe ser functional o non_functional',
  })
  type: RequirementType;

  @ApiProperty({
    example: 'Emitir facturas electronicas',
    description: 'Titulo del requisito',
    maxLength: 500,
  })
  @IsNotEmpty({ message: 'El titulo es obligatorio' })
  @IsString({ message: 'El titulo debe ser texto' })
  @Matches(/\S/, { message: 'El titulo no puede estar vacio' })
  @MaxLength(500, { message: 'El titulo no puede superar 500 caracteres' })
  title: string;

  @ApiPropertyOptional({
    example: 'El sistema genera el XML firmado de cada factura',
    description: 'Descripcion del requisito',
  })
  @IsOptional()
  @IsString({ message: 'La descripcion debe ser texto' })
  description?: string | null;

  @ApiPropertyOptional({
    example: '- El XML valida contra el esquema oficial',
    description: 'Criterios de aceptacion',
  })
  @IsOptional()
  @IsString({ message: 'Los criterios de aceptacion deben ser texto' })
  acceptanceCriteria?: string | null;

  @ApiPropertyOptional({
    enum: TaskPriority,
    example: TaskPriority.MEDIUM,
    description: 'Prioridad (por defecto medium)',
  })
  @IsOptional()
  @IsEnum(TaskPriority, { message: 'La prioridad no es valida' })
  priority?: TaskPriority;

  @ApiPropertyOptional({
    enum: RequirementStatus,
    example: RequirementStatus.DRAFT,
    description: 'Estado (por defecto draft). Se cambia siempre a mano',
  })
  @IsOptional()
  @IsEnum(RequirementStatus, { message: 'El estado no es valido' })
  status?: RequirementStatus;

  @ApiPropertyOptional({
    example: '3f1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
    description: 'Modulo del mismo proyecto (opcional)',
  })
  @IsOptional()
  @IsUUID('4', { message: 'El moduleId debe ser un UUID valido' })
  moduleId?: string | null;

  @ApiPropertyOptional({
    example: 0,
    description: 'Posicion manual. Si se omite va al final',
  })
  @IsOptional()
  @IsInt({ message: 'La posicion debe ser un entero' })
  @Min(0, { message: 'La posicion no puede ser negativa' })
  position?: number;
}
