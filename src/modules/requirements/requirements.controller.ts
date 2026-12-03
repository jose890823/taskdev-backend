import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../auth/entities/user.entity';
import { CombinedAuthGuard } from '../api-keys/guards';
import { ApiKeyProjectParam, ApiKeyScopes } from '../api-keys/decorators';
import type { ApiKeyRequest } from '../api-keys/api-key.types';
import { assertApiKeyProject } from '../api-keys/api-key.policy';
import { RequirementsService } from './requirements.service';
import { NotesService } from './notes.service';
import { Requirement } from './entities/requirement.entity';
import {
  CreateNoteDto,
  CreateRequirementDto,
  ImportRequirementsDto,
  LinkTasksDto,
  ReorderRequirementsDto,
  RequirementQueryDto,
  UpdateRequirementDto,
} from './dto';

const API_KEY_PROJECT_QUERY = {
  name: 'projectId',
  required: false,
  description: 'Obligatorio solo con API key: proyecto ligado a la clave',
};

@ApiTags('Requirements')
@ApiBearerAuth()
@UseGuards(CombinedAuthGuard)
@Controller()
export class RequirementsController {
  constructor(
    private readonly requirementsService: RequirementsService,
    private readonly notesService: NotesService,
  ) {}

  // ============================================
  // PROJECT SCOPE
  // ============================================

  @Post('projects/:projectId/requirements')
  @ApiKeyScopes('requirements:write')
  @ApiKeyProjectParam('projectId')
  @ApiOperation({
    summary: 'Crear requisito (RF/RNF) en un proyecto',
    description:
      'Si no se envia code, se genera el siguiente RF-NN o RNF-NN. Requiere rol owner, admin o member',
  })
  @ApiResponse({ status: 201, description: 'Requisito creado' })
  @ApiResponse({ status: 400, description: 'Datos o modulo invalidos' })
  @ApiResponse({ status: 403, description: 'Sin permisos en el proyecto' })
  @ApiResponse({ status: 409, description: 'Codigo ya usado en el proyecto' })
  async create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateRequirementDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    assertApiKeyProject(request, projectId);
    return this.requirementsService.create(projectId, dto, user);
  }

  @Get('projects/:projectId/requirements')
  @ApiKeyScopes('requirements:read')
  @ApiKeyProjectParam('projectId')
  @ApiOperation({
    summary: 'Listar requisitos del proyecto con su progreso',
    description:
      'Ordenados por tipo (RF primero) y posicion. progress.percent es null cuando el requisito no tiene tareas',
  })
  @ApiResponse({ status: 200, description: 'Lista de requisitos' })
  @ApiResponse({ status: 403, description: 'No eres miembro del proyecto' })
  async findByProject(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query() query: RequirementQueryDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    assertApiKeyProject(request, projectId);
    await this.requirementsService.assertCanRead(projectId, user);
    return this.requirementsService.findByProject(projectId, query);
  }

  @Get('projects/:projectId/requirements/summary')
  @ApiKeyScopes('requirements:read')
  @ApiKeyProjectParam('projectId')
  @ApiOperation({
    summary: 'Progreso global del proyecto por requisitos',
    description:
      'Ej.: "18 de 60 requisitos completos". Los descartados no cuentan en el total',
  })
  @ApiResponse({ status: 200, description: 'Resumen de requisitos' })
  async getSummary(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    assertApiKeyProject(request, projectId);
    await this.requirementsService.assertCanRead(projectId, user);
    return this.requirementsService.getProjectSummary(projectId);
  }

  @Post('projects/:projectId/requirements/import')
  @ApiKeyScopes('requirements:write')
  @ApiKeyProjectParam('projectId')
  @ApiOperation({
    summary: 'Importar requisitos desde Markdown',
    description:
      'Crea un requisito por cada linea con codigo RF-xx o RNF-xx y titulo. Los codigos que ya existen se omiten',
  })
  @ApiResponse({ status: 201, description: 'Resultado de la importacion' })
  @ApiResponse({ status: 400, description: 'Documento sin requisitos' })
  async importMarkdown(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: ImportRequirementsDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    assertApiKeyProject(request, projectId);
    return this.requirementsService.importMarkdown(projectId, dto, user);
  }

  @Patch('projects/:projectId/requirements/reorder')
  @ApiKeyScopes('requirements:write')
  @ApiKeyProjectParam('projectId')
  @ApiOperation({ summary: 'Reordenar requisitos del proyecto' })
  @ApiResponse({ status: 200, description: 'Requisitos reordenados' })
  @ApiResponse({ status: 400, description: 'IDs de otro proyecto' })
  async reorder(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: ReorderRequirementsDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    assertApiKeyProject(request, projectId);
    await this.requirementsService.reorder(projectId, dto.ids, user);
    return { message: 'Requisitos reordenados' };
  }

  // ============================================
  // REQUIREMENT SCOPE
  // ============================================

  @Get('requirements/:id')
  @ApiKeyScopes('requirements:read')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Detalle del requisito con progreso y tareas vinculadas',
  })
  @ApiResponse({ status: 200, description: 'Detalle del requisito' })
  @ApiResponse({ status: 404, description: 'Requisito no encontrado' })
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const requirement = await this.loadReadable(id, user, request);
    return this.requirementsService.findDetail(requirement);
  }

  @Patch('requirements/:id')
  @ApiKeyScopes('requirements:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Actualizar requisito',
    description: 'El estado done se marca a mano; no depende del progreso',
  })
  @ApiResponse({ status: 200, description: 'Requisito actualizado' })
  @ApiResponse({ status: 409, description: 'Codigo ya usado en el proyecto' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateRequirementDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const requirement = await this.loadReadable(id, user, request);
    return this.requirementsService.update(requirement, dto, user);
  }

  @Delete('requirements/:id')
  @ApiKeyScopes('requirements:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Eliminar requisito (soft delete)',
    description:
      'Quita tambien sus vinculos con tareas. Requiere rol owner o admin',
  })
  @ApiResponse({ status: 200, description: 'Requisito eliminado' })
  @ApiResponse({ status: 403, description: 'Sin permisos para eliminar' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const requirement = await this.loadReadable(id, user, request);
    await this.requirementsService.remove(requirement, user);
    return { message: 'Requisito eliminado' };
  }

  @Post('requirements/:id/tasks')
  @HttpCode(HttpStatus.OK)
  @ApiKeyScopes('requirements:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Vincular tareas al requisito',
    description:
      'Sin condiciones de estado (de la tarea ni del requisito). Vincular una tarea ya vinculada no hace nada',
  })
  @ApiResponse({ status: 200, description: 'Tareas vinculadas' })
  @ApiResponse({ status: 400, description: 'Tarea de otro proyecto' })
  @ApiResponse({ status: 404, description: 'Tarea no encontrada' })
  async linkTasks(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LinkTasksDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const requirement = await this.loadReadable(id, user, request);
    return this.requirementsService.linkTasks(requirement, dto.taskIds, user);
  }

  @Delete('requirements/:id/tasks/:taskId')
  @ApiKeyScopes('requirements:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Desvincular una tarea del requisito',
    description:
      'Sin condiciones de estado. Desvincular una tarea no vinculada no es un error (unlinked: false)',
  })
  @ApiResponse({ status: 200, description: 'Resultado de la desvinculacion' })
  async unlinkTask(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const requirement = await this.loadReadable(id, user, request);
    return this.requirementsService.unlinkTask(requirement, taskId, user);
  }

  // ============================================
  // REQUIREMENT NOTES
  // ============================================

  @Get('requirements/:id/notes')
  @ApiKeyScopes('notes:read')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({ summary: 'Listar notas del requisito' })
  @ApiResponse({ status: 200, description: 'Notas en orden de creacion' })
  async findNotes(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const requirement = await this.loadReadable(id, user, request);
    return this.notesService.findByParent({ requirementId: requirement.id });
  }

  @Post('requirements/:id/notes')
  @ApiKeyScopes('notes:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Agregar una nota al requisito',
    description: 'Un requisito puede tener varias notas, de cualquier longitud',
  })
  @ApiResponse({ status: 201, description: 'Nota creada' })
  async createNote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateNoteDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const requirement = await this.loadReadable(id, user, request);
    return this.notesService.create(
      { requirementId: requirement.id },
      dto.content,
      user,
    );
  }

  /** Load a live requirement the caller (and its API key) can read. */
  private async loadReadable(
    id: string,
    user: User,
    request: ApiKeyRequest,
  ): Promise<Requirement> {
    const requirement = await this.requirementsService.findById(id);
    assertApiKeyProject(request, requirement.projectId);
    await this.requirementsService.assertCanRead(requirement.projectId, user);
    return requirement;
  }
}
