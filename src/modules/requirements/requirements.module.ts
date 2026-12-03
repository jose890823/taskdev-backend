import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Requirement } from './entities/requirement.entity';
import { TaskRequirement } from './entities/task-requirement.entity';
import { Note } from './entities/note.entity';
import { Task } from '../tasks/entities/task.entity';
import { Project } from '../projects/entities/project.entity';
import { ProjectModule } from '../project-modules/entities/project-module.entity';
import { RequirementsService } from './requirements.service';
import { NotesService } from './notes.service';
import { RequirementsController } from './requirements.controller';
import { TaskRequirementsController } from './task-requirements.controller';
import { NotesController } from './notes.controller';
import { TasksModule } from '../tasks/tasks.module';
import { ProjectsModule } from '../projects/projects.module';
import { ActivityModule } from '../activity/activity.module';
import { ApiKeysModule } from '../api-keys/api-keys.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Requirement,
      TaskRequirement,
      Note,
      Task,
      Project,
      ProjectModule,
    ]),
    TasksModule,
    ProjectsModule,
    ActivityModule,
    ApiKeysModule,
    AuthModule,
  ],
  controllers: [
    RequirementsController,
    TaskRequirementsController,
    NotesController,
  ],
  providers: [RequirementsService, NotesService],
  exports: [RequirementsService, NotesService],
})
export class RequirementsModule {}
