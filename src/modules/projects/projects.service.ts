import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Project } from './entities/project.entity';
import { ProjectMember, ProjectRole } from './entities/project-member.entity';
import { OrganizationRole } from '../organizations/entities/organization-member.entity';
import { strongestProjectRole } from '../../common/utils/task-permissions.util';
import { CreateProjectDto, UpdateProjectDto, AddProjectMemberDto } from './dto';
import { User } from '../auth/entities/user.entity';
import { isUuid } from '../../common/utils/identifier.util';

export interface ProjectParentRef {
  id: string;
  name: string;
  systemCode: string;
}

export interface ProjectWithMeta {
  id: string;
  parent: ProjectParentRef | null;
  childCount: number;
  [key: string]: unknown;
}

/** A listed project with the requesting user's effective role. */
export type ProjectWithRole = Project & {
  myRole: ProjectRole | null;
  viaManager: boolean;
};

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    @InjectRepository(Project)
    private readonly projectRepository: Repository<Project>,
    @InjectRepository(ProjectMember)
    private readonly memberRepository: Repository<ProjectMember>,
    private readonly eventEmitter: EventEmitter2,
    private readonly dataSource: DataSource,
  ) {}

  async create(dto: CreateProjectDto, user: User): Promise<Project> {
    // Validar proyecto padre si se proporcionó
    let parent: Project | null = null;
    if (dto.parentId) {
      parent = await this.projectRepository.findOne({
        where: { id: dto.parentId },
      });
      if (!parent) {
        throw new NotFoundException('Proyecto padre no encontrado');
      }
      // Max depth: 2 niveles — el padre no puede tener padre
      if (parent.parentId) {
        throw new BadRequestException(
          'No se permite crear sub-proyectos de mas de 2 niveles de profundidad',
        );
      }
      // Verificar que el usuario tiene acceso al proyecto padre
      await this.verifyMemberAccess(dto.parentId, user.id, user.isSuperAdmin());
    }

    // Resolve effective organizationId without mutating the DTO
    const effectiveOrgId =
      dto.organizationId || (parent ? parent.organizationId : null);

    const project = await this.dataSource.transaction(async (manager) => {
      const slug = this.generateSlug(dto.name);

      const newProject = manager.create(Project, {
        ...dto,
        slug,
        ownerId: user.id,
        organizationId: effectiveOrgId || null,
        parentId: dto.parentId || null,
      });
      await manager.save(newProject);

      const member = manager.create(ProjectMember, {
        projectId: newProject.id,
        userId: user.id,
        role: ProjectRole.OWNER,
      });
      await manager.save(member);

      return newProject;
    });

    // Emit AFTER transaction committed successfully
    this.eventEmitter.emit('project.created', { projectId: project.id });

    this.logger.log(`Proyecto creado: ${project.name} por ${user.email}`);
    return project;
  }

  async findAll(
    userId: string,
    organizationId?: string,
    personal?: boolean,
    includeChildren = false,
  ): Promise<ProjectWithRole[]> {
    const qb = this.projectRepository
      .createQueryBuilder('p')
      .where('p.isActive = :isActive', { isActive: true })
      .andWhere(
        `(p.ownerId = :userId
          OR EXISTS (SELECT 1 FROM project_members pm WHERE pm."projectId" = p.id AND pm."userId" = :userId)
          OR EXISTS (SELECT 1 FROM organization_members om WHERE om."organizationId" = p."organizationId" AND om."userId" = :userId AND om.role = '${OrganizationRole.MANAGER}'))`,
        { userId },
      );

    if (organizationId) {
      qb.andWhere('p.organizationId = :organizationId', { organizationId });
    } else if (personal) {
      qb.andWhere('p.organizationId IS NULL');
    }

    // Por defecto excluir sub-proyectos (solo mostrar proyectos raiz)
    if (!includeChildren) {
      qb.andWhere('p.parentId IS NULL');
    }

    const projects = await qb.orderBy('p.createdAt', 'DESC').getMany();
    return this.withMyRole(projects, userId);
  }

  /**
   * Adds the user's effective role to each project (`myRole`), and whether it
   * comes from being manager of the project's organization (`viaManager`).
   * Two queries for the whole list.
   */
  private async withMyRole(
    projects: Project[],
    userId: string,
  ): Promise<ProjectWithRole[]> {
    if (projects.length === 0) return [];
    const memberships = await this.memberRepository.find({
      where: { userId, projectId: In(projects.map((p) => p.id)) },
      select: ['projectId', 'role'],
    });
    const roleByProject = new Map(
      memberships.map((m) => [m.projectId, m.role]),
    );
    const orgIds = [
      ...new Set(projects.map((p) => p.organizationId).filter(Boolean)),
    ] as string[];
    const managedOrgs = new Set<string>();
    if (orgIds.length > 0) {
      const rows: { organizationId: string }[] = await this.dataSource.query(
        `SELECT "organizationId" FROM organization_members
          WHERE "userId" = $1 AND role = $2 AND "organizationId" = ANY($3)`,
        [userId, OrganizationRole.MANAGER, orgIds],
      );
      rows.forEach((r) => managedOrgs.add(r.organizationId));
    }
    return projects.map((project) => {
      let role = roleByProject.get(project.id) ?? null;
      if (project.ownerId === userId) {
        role = strongestProjectRole(role, ProjectRole.OWNER);
      }
      const isManager =
        !!project.organizationId && managedOrgs.has(project.organizationId);
      const myRole = isManager
        ? strongestProjectRole(role, ProjectRole.QA)
        : role;
      return Object.assign(project, {
        myRole,
        viaManager: isManager && myRole !== role,
      });
    });
  }

  async findById(identifier: string): Promise<ProjectWithMeta> {
    const where = isUuid(identifier)
      ? { id: identifier }
      : { systemCode: identifier };
    const project = await this.projectRepository.findOne({
      where,
      relations: ['parent'],
    });
    if (!project) throw new NotFoundException('Proyecto no encontrado');

    // Contar hijos directos
    const childCount = await this.projectRepository.count({
      where: { parentId: project.id },
    });

    return {
      ...project,
      parent: project.parent
        ? {
            id: project.parent.id,
            name: project.parent.name,
            systemCode: project.parent.systemCode,
          }
        : null,
      childCount,
    };
  }

  async findChildren(parentId: string): Promise<Project[]> {
    const parent = await this.projectRepository.findOne({
      where: { id: parentId },
    });
    if (!parent) throw new NotFoundException('Proyecto padre no encontrado');

    return this.projectRepository.find({
      where: { parentId, isActive: true },
      order: { createdAt: 'ASC' },
    });
  }

  async findBySlug(slug: string): Promise<Project> {
    const project = await this.projectRepository.findOne({ where: { slug } });
    if (!project) throw new NotFoundException('Proyecto no encontrado');
    return project;
  }

  async update(
    identifier: string,
    dto: UpdateProjectDto,
    userId: string,
  ): Promise<Project> {
    const where = isUuid(identifier)
      ? { id: identifier }
      : { systemCode: identifier };
    const project = await this.projectRepository.findOne({ where });
    if (!project) throw new NotFoundException('Proyecto no encontrado');
    await this.verifyAdminAccess(project.id, userId);

    // Validate parentId change if provided
    if (dto.parentId !== undefined) {
      if (dto.parentId === project.id) {
        throw new BadRequestException(
          'Un proyecto no puede ser su propio padre',
        );
      }
      if (dto.parentId) {
        const newParent = await this.projectRepository.findOne({
          where: { id: dto.parentId },
        });
        if (!newParent) {
          throw new NotFoundException('Proyecto padre no encontrado');
        }
        if (newParent.parentId) {
          throw new BadRequestException(
            'No se permite crear sub-proyectos de mas de 2 niveles de profundidad',
          );
        }
        // Check if this project has children — can't become a child itself
        const childCount = await this.projectRepository.count({
          where: { parentId: project.id },
        });
        if (childCount > 0) {
          throw new BadRequestException(
            'Un proyecto con sub-proyectos no puede convertirse en sub-proyecto',
          );
        }
      }
    }

    if (dto.name && dto.name !== project.name) {
      project.slug = this.generateSlug(dto.name);
    }

    Object.assign(project, dto);
    return this.projectRepository.save(project);
  }

  async remove(
    identifier: string,
    userId: string,
    isSuperAdmin = false,
  ): Promise<void> {
    const where = isUuid(identifier)
      ? { id: identifier }
      : { systemCode: identifier };
    const project = await this.projectRepository.findOne({ where });
    if (!project) throw new NotFoundException('Proyecto no encontrado');
    if (!isSuperAdmin && project.ownerId !== userId) {
      throw new ForbiddenException('Solo el dueno puede eliminar el proyecto');
    }
    // Orphan children and soft-delete in a single atomic transaction to avoid
    // dangling parentId references if one operation fails.
    await this.dataSource.transaction(async (manager) => {
      await manager.update(
        Project,
        { parentId: project.id },
        { parentId: null },
      );
      await manager.softDelete(Project, project.id);
    });
  }

  async getMembers(identifier: string): Promise<ProjectMember[]> {
    const project = await this.findById(identifier);
    return this.memberRepository.find({
      where: { projectId: project.id },
      relations: ['user'],
      order: { createdAt: 'ASC' },
    });
  }

  async addMember(
    identifier: string,
    dto: AddProjectMemberDto,
    requestUserId: string,
  ): Promise<ProjectMember> {
    const project = await this.findById(identifier);
    await this.verifyAdminAccess(project.id, requestUserId);

    // CW-11: Prevent assigning OWNER role via addMember
    if (dto.role === ProjectRole.OWNER) {
      throw new BadRequestException(
        'No se puede asignar el rol de propietario. Use la transferencia de propiedad.',
      );
    }

    // CW-10: Validate userId exists before creating member
    const userExists = await this.dataSource
      .getRepository(User)
      .findOne({ where: { id: dto.userId }, select: ['id'] });
    if (!userExists) {
      throw new NotFoundException('Usuario no encontrado');
    }

    const existing = await this.memberRepository.findOne({
      where: { projectId: project.id, userId: dto.userId },
    });
    if (existing)
      throw new ConflictException('El usuario ya es miembro del proyecto');

    const member = this.memberRepository.create({
      projectId: project.id,
      ...dto,
    });
    const saved = await this.memberRepository.save(member);

    // Emit project.member_added
    if (dto.userId !== requestUserId) {
      const requestUser = await this.getMinimalUser(requestUserId);
      this.eventEmitter.emit('project.member_added', {
        projectId: project.id,
        projectSlug: project.slug,
        projectName: project.name,
        addedUserId: dto.userId,
        addedByName: requestUser
          ? `${requestUser.firstName} ${requestUser.lastName}`
          : 'Un administrador',
      });
    }

    return saved;
  }

  async removeMember(
    identifier: string,
    userId: string,
    requestUserId: string,
  ): Promise<void> {
    const project = await this.findById(identifier);
    await this.verifyAdminAccess(project.id, requestUserId);
    const member = await this.memberRepository.findOne({
      where: { projectId: project.id, userId },
    });
    if (!member) throw new NotFoundException('Miembro no encontrado');
    if (member.role === ProjectRole.OWNER) {
      throw new ForbiddenException(
        'No se puede eliminar al dueno del proyecto',
      );
    }
    await this.memberRepository.remove(member);

    // Emit project.member_removed
    if (userId !== requestUserId) {
      const requestUser = await this.getMinimalUser(requestUserId);
      this.eventEmitter.emit('project.member_removed', {
        projectId: project.id,
        projectName: project.name,
        removedUserId: userId,
        removedByName: requestUser
          ? `${requestUser.firstName} ${requestUser.lastName}`
          : 'Un administrador',
      });
    }
  }

  async hasAdminAccess(projectId: string, userId: string): Promise<boolean> {
    const member = await this.memberRepository.findOne({
      where: { projectId, userId },
    });
    return (
      !!member &&
      (member.role === ProjectRole.OWNER || member.role === ProjectRole.ADMIN)
    );
  }

  /** True when the user has any effective role in the project. */
  async isMember(projectId: string, userId: string): Promise<boolean> {
    return (await this.getMemberRole(projectId, userId)) !== null;
  }

  /**
   * Effective role of the user in the project: the membership role, raised to
   * QA when the user is manager of the project's organization (an
   * organization manager reviews every project of it without joining each
   * one). Owner/admin of the organization get nothing from this.
   */
  async getMemberRole(
    projectId: string,
    userId: string,
  ): Promise<ProjectRole | null> {
    const member = await this.memberRepository.findOne({
      where: { projectId, userId },
    });
    const memberRole = member?.role ?? null;
    if (strongestProjectRole(memberRole, ProjectRole.QA) === memberRole) {
      return memberRole;
    }
    const isManager = await this.isOrganizationManager(projectId, userId);
    return isManager ? ProjectRole.QA : memberRole;
  }

  async verifyMemberAccess(
    projectId: string,
    userId: string,
    isSuperAdmin = false,
  ): Promise<void> {
    if (isSuperAdmin) return;
    if (!(await this.isMember(projectId, userId))) {
      throw new ForbiddenException('No tienes acceso a este proyecto');
    }
  }

  private async isOrganizationManager(
    projectId: string,
    userId: string,
  ): Promise<boolean> {
    const rows: { isManager: boolean }[] = await this.dataSource.query(
      `SELECT EXISTS (
         SELECT 1
           FROM projects p
           JOIN organization_members om
             ON om."organizationId" = p."organizationId"
          WHERE p.id = $1
            AND p."deletedAt" IS NULL
            AND om."userId" = $2
            AND om.role = '${OrganizationRole.MANAGER}'
       ) AS "isManager"`,
      [projectId, userId],
    );
    return rows[0]?.isManager === true;
  }

  async addMemberByUserId(
    projectId: string,
    userId: string,
    role: ProjectRole,
    addedByName = 'El sistema',
  ): Promise<ProjectMember> {
    const existing = await this.memberRepository.findOne({
      where: { projectId, userId },
    });
    if (existing)
      throw new ConflictException('El usuario ya es miembro del proyecto');

    const member = this.memberRepository.create({ projectId, userId, role });
    const saved = await this.memberRepository.save(member);

    // Emit project.member_added
    const project = await this.findById(projectId);
    this.eventEmitter.emit('project.member_added', {
      projectId,
      projectSlug: project.slug,
      projectName: project.name,
      addedUserId: userId,
      addedByName,
    });

    return saved;
  }

  private async getMinimalUser(
    userId: string,
  ): Promise<{ firstName: string; lastName: string } | null> {
    return this.dataSource.getRepository(User).findOne({
      where: { id: userId },
      select: ['id', 'firstName', 'lastName'],
    });
  }

  private async verifyAdminAccess(
    projectId: string,
    userId: string,
  ): Promise<void> {
    const hasAccess = await this.hasAdminAccess(projectId, userId);
    if (!hasAccess) {
      throw new ForbiddenException(
        'No tienes permisos de administrador en este proyecto',
      );
    }
  }

  private generateSlug(name: string): string {
    const base = name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const suffix = Math.random().toString(36).substring(2, 6);
    return `${base}-${suffix}`;
  }
}
