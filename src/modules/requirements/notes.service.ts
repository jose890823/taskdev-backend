import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity';
import { Note } from './entities/note.entity';

export interface NoteView {
  id: string;
  requirementId: string | null;
  taskId: string | null;
  content: string;
  createdAt: Date;
  updatedAt: Date;
  isEdited: boolean;
  author: {
    id: string;
    firstName: string;
    lastName: string;
    email: string;
  } | null;
}

export type NoteParent = { requirementId: string } | { taskId: string };

/**
 * Notes are editable annotations, any number per requirement or task and of
 * any length. Whoever can see the parent reads and adds notes; only the
 * author (or a super admin) edits or deletes them.
 */
@Injectable()
export class NotesService {
  private readonly logger = new Logger(NotesService.name);

  constructor(
    @InjectRepository(Note)
    private readonly noteRepository: Repository<Note>,
  ) {}

  async findByParent(parent: NoteParent): Promise<NoteView[]> {
    const qb = this.noteRepository
      .createQueryBuilder('n')
      .leftJoin('n.author', 'a')
      .addSelect(['a.id', 'a.firstName', 'a.lastName', 'a.email']);
    if ('requirementId' in parent) {
      qb.where('n.requirementId = :id', { id: parent.requirementId });
    } else {
      qb.where('n.taskId = :id', { id: parent.taskId });
    }
    const notes = await qb
      .orderBy('n.createdAt', 'ASC')
      .addOrderBy('n.id', 'ASC')
      .getMany();
    return notes.map((note) => this.toView(note, note.author ?? null));
  }

  async create(
    parent: NoteParent,
    content: string,
    user: User,
  ): Promise<NoteView> {
    const note = this.noteRepository.create({
      requirementId: 'requirementId' in parent ? parent.requirementId : null,
      taskId: 'taskId' in parent ? parent.taskId : null,
      content,
      createdById: user.id,
    });
    const saved = await this.noteRepository.save(note);
    this.logger.log(`Nota ${saved.id} creada por ${user.id}`);
    return this.toView(saved, user);
  }

  async findById(id: string): Promise<Note> {
    const note = await this.noteRepository.findOne({
      where: { id },
      relations: { author: true },
    });
    if (!note) throw new NotFoundException('Nota no encontrada');
    return note;
  }

  async update(note: Note, content: string, user: User): Promise<NoteView> {
    this.assertAuthor(note, user, 'editar');
    note.content = content;
    const saved = await this.noteRepository.save(note);
    return this.toView(saved, note.author ?? null);
  }

  async remove(note: Note, user: User): Promise<void> {
    this.assertAuthor(note, user, 'eliminar');
    await this.noteRepository.softDelete({ id: note.id });
  }

  private assertAuthor(note: Note, user: User, action: string): void {
    if (note.createdById !== user.id && !user.isSuperAdmin()) {
      throw new ForbiddenException(`Solo el autor puede ${action} la nota`);
    }
  }

  private toView(
    note: Note,
    author: Pick<User, 'id' | 'firstName' | 'lastName' | 'email'> | null,
  ): NoteView {
    return {
      id: note.id,
      requirementId: note.requirementId,
      taskId: note.taskId,
      content: note.content,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      isEdited: note.updatedAt.getTime() !== note.createdAt.getTime(),
      author: author
        ? {
            id: author.id,
            firstName: author.firstName,
            lastName: author.lastName,
            email: author.email,
          }
        : null,
    };
  }
}
