import { ProjectRole } from '../../modules/projects/entities/project-member.entity';

const WRITE_ROLES = [
  ProjectRole.OWNER,
  ProjectRole.ADMIN,
  ProjectRole.QA,
  ProjectRole.MEMBER,
];
const ADMIN_ROLES = [ProjectRole.OWNER, ProjectRole.ADMIN];
/** Roles that edit, assign and review (change status of) any task. */
const REVIEW_ROLES = [...ADMIN_ROLES, ProjectRole.QA];

/** Strength order used to merge a membership role with a derived one. */
const ROLE_RANK: Record<ProjectRole, number> = {
  [ProjectRole.OWNER]: 5,
  [ProjectRole.ADMIN]: 4,
  [ProjectRole.QA]: 3,
  [ProjectRole.MEMBER]: 2,
  [ProjectRole.VIEWER]: 1,
};

export function canCreateTask(role: ProjectRole | null): boolean {
  return role !== null && WRITE_ROLES.includes(role);
}

export function canEditTask(
  role: ProjectRole | null,
  isCreator: boolean,
): boolean {
  if (role !== null && REVIEW_ROLES.includes(role)) return true;
  return isCreator && role !== null && WRITE_ROLES.includes(role);
}

/**
 * Owner and admin delete any task; QA (also an organization manager, who acts
 * as QA) deletes only the tasks they created. Callers without a creator
 * (requirements) keep the owner/admin rule.
 */
export function canDeleteTask(
  role: ProjectRole | null,
  isCreator = false,
): boolean {
  if (role !== null && ADMIN_ROLES.includes(role)) return true;
  return isCreator && role === ProjectRole.QA;
}

export function canAssignTask(role: ProjectRole | null): boolean {
  return role !== null && WRITE_ROLES.includes(role);
}

export function strongestProjectRole(
  a: ProjectRole | null,
  b: ProjectRole | null,
): ProjectRole | null {
  if (a === null) return b;
  if (b === null) return a;
  return ROLE_RANK[a] >= ROLE_RANK[b] ? a : b;
}
