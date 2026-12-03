import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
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
import { TasksService } from '../tasks/tasks.service';
import { Task } from '../tasks/entities/task.entity';
import { RequirementsService } from './requirements.service';
import { NotesService } from './notes.service';
import { CreateNoteDto, LinkRequirementsDto } from './dto';

const API_KEY_PROJECT_QUERY = {
  name: 'projectId',
  required: false,
  description: 'Obligatorio solo con API key: proyecto ligado a la clave',
};

/** Requirements and notes seen from a task. */
@ApiTags('Requirements')
@ApiBearerAuth()
@UseGuards(CombinedAuthGuard)
@Controller('tasks/:taskId')
export class TaskRequirementsController {
  constructor(
    private readonly tasksService: TasksService,
    private readonly requirementsService: RequirementsService,
    private readonly notesService: NotesService,
  ) {}

  @Get('requirements')
  @ApiKeyScopes('requirements:read')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Requisitos a los que pertenece la tarea, con su progreso',
  })
  @ApiResponse({ status: 200, description: 'Lista de requisitos' })
  async findRequirements(
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const task = await this.loadTask(taskId, user, request);
    return this.requirementsService.getTaskRequirements(task.id);
  }

  @Post('requirements')
  @HttpCode(HttpStatus.OK)
  @ApiKeyScopes('requirements:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Vincular la tarea a requisitos',
    description:
      'Sin condiciones de estado. Vincular un requisito ya vinculado no hace nada',
  })
  @ApiResponse({ status: 200, description: 'Requisitos vinculados' })
  @ApiResponse({ status: 400, description: 'Requisito de otro proyecto' })
  async linkRequirements(
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: LinkRequirementsDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const task = await this.loadTask(taskId, user, request);
    return this.requirementsService.linkRequirementsToTask(
      task,
      dto.requirementIds,
      user,
    );
  }

  @Delete('requirements/:requirementId')
  @ApiKeyScopes('requirements:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Desvincular la tarea de un requisito',
    description:
      'Desvincular algo no vinculado no es un error (unlinked: false)',
  })
  @ApiResponse({ status: 200, description: 'Resultado de la desvinculacion' })
  async unlinkRequirement(
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Param('requirementId', ParseUUIDPipe) requirementId: string,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const task = await this.loadTask(taskId, user, request);
    return this.requirementsService.unlinkRequirementFromTask(
      task,
      requirementId,
      user,
    );
  }

  @Get('notes')
  @ApiKeyScopes('notes:read')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Listar notas de la tarea',
    description:
      'Las notas son anotaciones editables, distintas de los comentarios',
  })
  @ApiResponse({ status: 200, description: 'Notas en orden de creacion' })
  async findNotes(
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const task = await this.loadTask(taskId, user, request);
    return this.notesService.findByParent({ taskId: task.id });
  }

  @Post('notes')
  @ApiKeyScopes('notes:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery(API_KEY_PROJECT_QUERY)
  @ApiOperation({
    summary: 'Agregar una nota a la tarea',
    description: 'Una tarea puede tener varias notas, de cualquier longitud',
  })
  @ApiResponse({ status: 201, description: 'Nota creada' })
  async createNote(
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: CreateNoteDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const task = await this.loadTask(taskId, user, request);
    return this.notesService.create({ taskId: task.id }, dto.content, user);
  }

  private async loadTask(
    taskId: string,
    user: User,
    request: ApiKeyRequest,
  ): Promise<Task> {
    const task = await this.tasksService.verifyTaskAccess(
      taskId,
      user.id,
      user.isSuperAdmin(),
      request.identity?.authType === 'api-key'
        ? request.identity.projectId
        : undefined,
    );
    assertApiKeyProject(request, task.projectId);
    return task;
  }
}
