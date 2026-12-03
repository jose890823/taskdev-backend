import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsOptional,
  IsUUID,
} from 'class-validator';

export const MAX_LINKS_PER_REQUEST = 500;

export class LinkTasksDto {
  @ApiProperty({
    example: ['cd64e0b9-d4c9-4ebd-9a8f-cd79c45e26c9'],
    description:
      'Tareas del mismo proyecto a vincular. Vincular una tarea ya vinculada no hace nada',
    type: [String],
  })
  @IsArray({ message: 'taskIds debe ser una lista' })
  @ArrayNotEmpty({ message: 'Indica al menos una tarea' })
  @ArrayMaxSize(MAX_LINKS_PER_REQUEST, {
    message: `No se pueden vincular mas de ${MAX_LINKS_PER_REQUEST} tareas a la vez`,
  })
  @ArrayUnique({ message: 'taskIds no puede tener repetidos' })
  @IsUUID('4', { each: true, message: 'Cada taskId debe ser un UUID valido' })
  taskIds: string[];

  @ApiPropertyOptional({
    description:
      'Proyecto ligado a la API key (solo para autenticacion por API key)',
    example: '68744547-3147-4d43-b498-d7e767893b10',
  })
  @IsOptional()
  @IsUUID('4', { message: 'El projectId debe ser un UUID valido' })
  projectId?: string;
}

export class LinkRequirementsDto {
  @ApiProperty({
    example: ['0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d'],
    description:
      'Requisitos del mismo proyecto de la tarea. Vincular uno ya vinculado no hace nada',
    type: [String],
  })
  @IsArray({ message: 'requirementIds debe ser una lista' })
  @ArrayNotEmpty({ message: 'Indica al menos un requisito' })
  @ArrayMaxSize(MAX_LINKS_PER_REQUEST, {
    message: `No se pueden vincular mas de ${MAX_LINKS_PER_REQUEST} requisitos a la vez`,
  })
  @ArrayUnique({ message: 'requirementIds no puede tener repetidos' })
  @IsUUID('4', {
    each: true,
    message: 'Cada requirementId debe ser un UUID valido',
  })
  requirementIds: string[];

  @ApiPropertyOptional({
    description:
      'Proyecto ligado a la API key (solo para autenticacion por API key)',
    example: '68744547-3147-4d43-b498-d7e767893b10',
  })
  @IsOptional()
  @IsUUID('4', { message: 'El projectId debe ser un UUID valido' })
  projectId?: string;
}
