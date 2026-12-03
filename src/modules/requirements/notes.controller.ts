import {
  Body,
  Controller,
  Delete,
  Param,
  ParseUUIDPipe,
  Patch,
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
import { RequirementsService } from './requirements.service';
import { NotesService } from './notes.service';
import { Note } from './entities/note.entity';
import { UpdateNoteDto } from './dto';

@ApiTags('Notes')
@ApiBearerAuth()
@UseGuards(CombinedAuthGuard)
@Controller('notes')
export class NotesController {
  constructor(
    private readonly notesService: NotesService,
    private readonly requirementsService: RequirementsService,
    private readonly tasksService: TasksService,
  ) {}

  @Patch(':id')
  @ApiKeyScopes('notes:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery({
    name: 'projectId',
    required: false,
    description: 'Obligatorio solo con API key: proyecto ligado a la clave',
  })
  @ApiOperation({ summary: 'Editar una nota (solo el autor)' })
  @ApiResponse({ status: 200, description: 'Nota actualizada' })
  @ApiResponse({ status: 403, description: 'No eres el autor' })
  @ApiResponse({ status: 404, description: 'Nota no encontrada' })
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateNoteDto,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const note = await this.loadAccessible(id, user, request);
    return this.notesService.update(note, dto.content, user);
  }

  @Delete(':id')
  @ApiKeyScopes('notes:write')
  @ApiKeyProjectParam('projectId')
  @ApiQuery({
    name: 'projectId',
    required: false,
    description: 'Obligatorio solo con API key: proyecto ligado a la clave',
  })
  @ApiOperation({ summary: 'Eliminar una nota (solo el autor)' })
  @ApiResponse({ status: 200, description: 'Nota eliminada' })
  @ApiResponse({ status: 403, description: 'No eres el autor' })
  async remove(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: User,
    @Req() request: ApiKeyRequest,
  ) {
    const note = await this.loadAccessible(id, user, request);
    await this.notesService.remove(note, user);
    return { message: 'Nota eliminada' };
  }

  /** The caller must still see the note's live requirement or task. */
  private async loadAccessible(
    id: string,
    user: User,
    request: ApiKeyRequest,
  ): Promise<Note> {
    const note = await this.notesService.findById(id);
    if (note.requirementId) {
      const requirement = await this.requirementsService.findById(
        note.requirementId,
      );
      assertApiKeyProject(request, requirement.projectId);
      await this.requirementsService.assertCanRead(requirement.projectId, user);
    } else if (note.taskId) {
      const task = await this.tasksService.verifyTaskAccess(
        note.taskId,
        user.id,
        user.isSuperAdmin(),
        request.identity?.authType === 'api-key'
          ? request.identity.projectId
          : undefined,
      );
      assertApiKeyProject(request, task.projectId);
    }
    return note;
  }
}
