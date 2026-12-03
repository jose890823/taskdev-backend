import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { User } from '../auth/entities/user.entity';
import { Note } from './entities/note.entity';
import { NotesService } from './notes.service';

const author = {
  id: 'author',
  firstName: 'Ana',
  lastName: 'Lopez',
  email: 'ana@test.com',
};

function makeUser(id: string, superAdmin = false): User {
  return {
    ...author,
    id,
    isSuperAdmin: () => superAdmin,
  } as unknown as User;
}

function makeNote(overrides: Partial<Note> = {}): Note {
  const created = new Date('2026-12-03T10:00:00Z');
  return {
    id: 'note-1',
    requirementId: 'req-1',
    taskId: null,
    createdById: 'author',
    author: author as User,
    content: 'Hola',
    createdAt: created,
    updatedAt: created,
    deletedAt: null,
    ...overrides,
  } as Note;
}

describe('NotesService', () => {
  let service: NotesService;
  const repository = {
    create: jest.fn((data: Partial<Note>) => data),
    save: jest.fn(),
    findOne: jest.fn(),
    softDelete: jest.fn(),
    createQueryBuilder: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    repository.create.mockImplementation((data: Partial<Note>) => data);
    const module = await Test.createTestingModule({
      providers: [
        NotesService,
        { provide: getRepositoryToken(Note), useValue: repository },
      ],
    }).compile();
    service = module.get(NotesService);
  });

  describe('create', () => {
    it.each([
      [{ requirementId: 'req-1' }, { requirementId: 'req-1', taskId: null }],
      [{ taskId: 'task-1' }, { requirementId: null, taskId: 'task-1' }],
    ])('attaches the note to exactly one parent %p', async (parent, ids) => {
      const created = new Date();
      repository.save.mockImplementation((note: Note) =>
        Promise.resolve({
          ...note,
          id: 'n',
          createdAt: created,
          updatedAt: created,
        }),
      );

      const view = await service.create(parent, 'texto', makeUser('author'));

      expect(repository.create).toHaveBeenCalledWith({
        ...ids,
        content: 'texto',
        createdById: 'author',
      });
      expect(view).toMatchObject({ ...ids, content: 'texto', isEdited: false });
      expect(view.author).toEqual(author);
    });

    it('keeps very long content intact', async () => {
      const content = 'x'.repeat(500_000);
      repository.save.mockImplementation((note: Note) =>
        Promise.resolve({
          ...note,
          createdAt: new Date(),
          updatedAt: new Date(0),
        }),
      );
      const view = await service.create(
        { taskId: 't' },
        content,
        makeUser('author'),
      );
      expect(view.content).toHaveLength(500_000);
    });
  });

  describe('findById', () => {
    it('throws 404 for a missing or deleted note', async () => {
      repository.findOne.mockResolvedValue(null);
      await expect(service.findById('x')).rejects.toThrow(NotFoundException);
    });
  });

  describe('update', () => {
    it('lets the author edit and flags the note as edited', async () => {
      const note = makeNote();
      repository.save.mockImplementation((n: Note) =>
        Promise.resolve({ ...n, updatedAt: new Date('2026-12-03T11:00:00Z') }),
      );

      const view = await service.update(note, 'Editada', makeUser('author'));

      expect(view.content).toBe('Editada');
      expect(view.isEdited).toBe(true);
    });

    it('lets a super admin edit', async () => {
      repository.save.mockImplementation((n: Note) => Promise.resolve(n));
      await expect(
        service.update(makeNote(), 'x', makeUser('root', true)),
      ).resolves.toBeDefined();
    });

    it('forbids other users', async () => {
      await expect(
        service.update(makeNote(), 'x', makeUser('other')),
      ).rejects.toThrow('Solo el autor puede editar la nota');
      expect(repository.save).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('soft deletes for the author', async () => {
      await service.remove(makeNote(), makeUser('author'));
      expect(repository.softDelete).toHaveBeenCalledWith({ id: 'note-1' });
    });

    it('forbids other users', async () => {
      await expect(
        service.remove(makeNote(), makeUser('other')),
      ).rejects.toThrow(ForbiddenException);
      expect(repository.softDelete).not.toHaveBeenCalled();
    });
  });

  describe('findByParent', () => {
    it('orders by creation and filters by the parent column', async () => {
      const qb = {
        leftJoin: () => qb,
        addSelect: () => qb,
        where: jest.fn(() => qb),
        orderBy: jest.fn(() => qb),
        addOrderBy: () => qb,
        getMany: jest.fn().mockResolvedValue([makeNote()]),
      };
      repository.createQueryBuilder.mockReturnValue(qb);

      const notes = await service.findByParent({ taskId: 'task-1' });

      expect(qb.where).toHaveBeenCalledWith('n.taskId = :id', { id: 'task-1' });
      expect(qb.orderBy).toHaveBeenCalledWith('n.createdAt', 'ASC');
      expect(notes).toHaveLength(1);
      expect(notes[0].author).toEqual(author);
    });
  });
});
