import { ProjectRole } from '../../modules/projects/entities/project-member.entity';
import {
  canAssignTask,
  canCreateTask,
  canDeleteTask,
  canEditTask,
  strongestProjectRole,
} from './task-permissions.util';

const { OWNER, ADMIN, QA, MEMBER, VIEWER } = ProjectRole;

describe('task permissions', () => {
  it.each([
    [OWNER, true],
    [ADMIN, true],
    [QA, true],
    [MEMBER, true],
    [VIEWER, false],
    [null, false],
  ])('canCreateTask(%p) = %p', (role, expected) => {
    expect(canCreateTask(role)).toBe(expected);
  });

  it.each([
    // role, isCreator, expected
    [OWNER, false, true],
    [ADMIN, false, true],
    [QA, false, true], // reviews any task (S2/S3)
    [MEMBER, false, false],
    [MEMBER, true, true],
    [VIEWER, true, false],
    [null, true, false],
  ])('canEditTask(%p, creator=%p) = %p', (role, isCreator, expected) => {
    expect(canEditTask(role, isCreator)).toBe(expected);
  });

  it.each([
    [OWNER, false, true],
    [ADMIN, false, true],
    [QA, false, false], // QA (and an organization manager) never delete others' tasks
    [QA, true, true], // ...but delete the ones they created
    [MEMBER, false, false],
    [MEMBER, true, false],
    [VIEWER, true, false],
    [null, true, false],
  ])('canDeleteTask(%p, creator=%p) = %p', (role, isCreator, expected) => {
    expect(canDeleteTask(role, isCreator)).toBe(expected);
  });

  it('without the creator flag it keeps the owner/admin rule (requirements)', () => {
    expect(canDeleteTask(QA)).toBe(false);
    expect(canDeleteTask(ADMIN)).toBe(true);
  });

  it.each([
    [QA, true],
    [MEMBER, true],
    [VIEWER, false],
  ])('canAssignTask(%p) = %p', (role, expected) => {
    expect(canAssignTask(role)).toBe(expected);
  });

  it.each([
    [null, QA, QA],
    [VIEWER, QA, QA],
    [MEMBER, QA, QA],
    [ADMIN, QA, ADMIN],
    [OWNER, QA, OWNER],
    [MEMBER, null, MEMBER],
    [null, null, null],
  ])('strongestProjectRole(%p, %p) = %p', (a, b, expected) => {
    expect(strongestProjectRole(a, b)).toBe(expected);
  });
});
