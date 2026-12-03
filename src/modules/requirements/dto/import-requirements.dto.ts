import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { RequirementStatus } from '../entities/requirement.entity';

export const MAX_IMPORT_MARKDOWN_LENGTH = 1_000_000;
export const MAX_IMPORTED_REQUIREMENTS = 1000;

export class ImportRequirementsDto {
  @ApiProperty({
    example:
      '- **RF-01** Crear usuarios\n- **RNF-01** Tiempo de respuesta menor a 2 s',
    description:
      'Documento Markdown. Cada linea que empieza por un codigo RF-xx o RNF-xx seguido de un titulo crea un requisito',
  })
  @IsNotEmpty({ message: 'El documento es obligatorio' })
  @IsString({ message: 'El documento debe ser texto' })
  @MaxLength(MAX_IMPORT_MARKDOWN_LENGTH, {
    message: 'El documento es demasiado grande',
  })
  markdown: string;

  @ApiPropertyOptional({
    enum: RequirementStatus,
    example: RequirementStatus.DRAFT,
    description: 'Estado de los requisitos creados (por defecto draft)',
  })
  @IsOptional()
  @IsEnum(RequirementStatus, { message: 'El estado no es valido' })
  status?: RequirementStatus;

  @ApiPropertyOptional({
    example: '3f1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d',
    description: 'Modulo del proyecto para todos los requisitos importados',
  })
  @IsOptional()
  @IsUUID('4', { message: 'El moduleId debe ser un UUID valido' })
  moduleId?: string;
}
