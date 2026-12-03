# Requirements & Notes API

Requirements (RF / RNF) per project, a free link between tasks and requirements, progress per requirement and multiple editable notes on requirements and tasks. Design: `docs/requisitos-por-proyecto.md` in the monorepo root. Interactive docs: Swagger (`/api/docs`, tags **Requirements** and **Notes**).

All routes are under `/api`, return the standard envelope (`{ success, data, ... }`) and accept a JWT or a project-bound API key.

## Rules

- **Linking is unconditional.** A task can be linked to or unlinked from a requirement whatever the status of either (done, discarded, completed...). Linking an already linked task, or unlinking one that is not linked, is a no-op, never an error. The only check is integrity: the task must belong to the requirement's project.
- **Many-to-many.** A task can belong to several requirements.
- **Progress** = completed linked tasks / linked tasks, rounded down (100 % only when every linked task is completed).
  - A task is completed when its status has `isCompleted = true`.
  - Only directly linked tasks count. Subtasks of a linked task do not add up, but a subtask linked directly counts on its own.
  - Soft-deleted tasks never count.
  - Without linked tasks: `percent: null`, `hasTasks: false` ("sin tareas", not 0 %).
- **`done` is set by hand.** Reaching 100 % does not change the requirement status.
- **Codes** are unique per project among live requirements and stored uppercase (`rf-11` → `RF-11`), with the format `PREFIX-SEGMENT[-SEGMENT...]`. Without a code, the next `RF-NN` / `RNF-NN` is generated. Generated numbers never reuse a deleted one.
- **Deleting** a task removes its links and the links of its direct subtasks. Deleting a requirement (soft delete) removes its links.
- **Notes** are editable annotations, separate from comments. Any number per requirement or task, of any length (up to the 50 MB request limit). Whoever can see the parent reads and adds notes; only the author, or a super admin, edits or deletes them.

## Access

| Action | Who |
|---|---|
| Read requirements, progress, summary | Any project member (viewer included) |
| Create, edit, reorder, import, link/unlink | Project owner, admin, qa, member |
| Delete a requirement | Project owner, admin |
| Read and add notes | Whoever can see the requirement/task |
| Edit or delete a note | Its author (or super admin) |

An organization `manager` acts as project `qa` in every project of its organization (see "Roles" below).

API key scopes: `requirements:read`, `requirements:write`, `notes:read`, `notes:write`. Routes without `:projectId` in the path need `?projectId=<bound project>` when called with an API key.

## Endpoints

### Project

| Method | Path | Description |
|---|---|---|
| POST | `/projects/:projectId/requirements` | Create. Body: `type` (required), `title` (required), `code`, `description`, `acceptanceCriteria`, `priority`, `status`, `moduleId`, `position` |
| GET | `/projects/:projectId/requirements` | List with progress. Query: `type`, `status`, `moduleId` (uuid or `none`), `search` (code/title), `minProgress`, `maxProgress` (0-100, exclude requirements without tasks), `hasTasks` |
| GET | `/projects/:projectId/requirements/summary` | `total`, `done`, `percentDone`, `discarded`, `byStatus`, `byType`, `withoutTasks`, `fullyProgressed` (discarded ones are not counted in `total`) |
| POST | `/projects/:projectId/requirements/import` | Body: `markdown`, `status`, `moduleId`. One requirement per line starting with `RF-xx` / `RNF-xx` + title (lists, headings, tables). Returns `created` and `skipped` (`already_exists`, `duplicate_in_document`, `missing_title`) |
| PATCH | `/projects/:projectId/requirements/reorder` | Body: `ids` in the new order |

### Requirement

| Method | Path | Description |
|---|---|---|
| GET | `/requirements/:id` | Detail with `progress`, linked `tasks` (with status) and `notesCount` |
| PATCH | `/requirements/:id` | Partial update; `description`, `acceptanceCriteria`, `moduleId` accept `null` |
| DELETE | `/requirements/:id` | Soft delete + remove links |
| POST | `/requirements/:id/tasks` | Body: `taskIds`. Returns `linkedTaskIds`, `alreadyLinkedTaskIds`, `progress` |
| DELETE | `/requirements/:id/tasks/:taskId` | Returns `unlinked` (false when it was not linked) and `progress` |
| GET / POST | `/requirements/:id/notes` | List (creation order) / add (`content`) |

### Task

| Method | Path | Description |
|---|---|---|
| GET | `/tasks/:taskId/requirements` | Requirements of the task, with progress |
| POST | `/tasks/:taskId/requirements` | Body: `requirementIds` |
| DELETE | `/tasks/:taskId/requirements/:requirementId` | Idempotent unlink |
| GET / POST | `/tasks/:taskId/notes` | List / add |

### Note

| Method | Path | Description |
|---|---|---|
| PATCH | `/notes/:id` | Body: `content`. Response has `isEdited: true` |
| DELETE | `/notes/:id` | Soft delete |

## Activity

`activity_logs` records `requirement_created`, `requirement_completed` (status changes to `done`), `requirement_task_linked` and `requirement_task_unlinked`, with `metadata.requirementId`.

## Database

Migration `1764000000000-CreateRequirementsAndNotes` creates `requirements`, `task_requirements` (PK `requirementId, taskId`) and `notes` (CHECK: exactly one of `requirementId` / `taskId`), and adds the four activity types. It matches TypeORM `synchronize` output exactly (`schema:log` is clean after `migration:run`).

## Roles: organization manager and project QA

| Capability | owner / admin (project) | qa (project) / manager (organization) | member | viewer |
|---|---|---|---|---|
| See the project, its tasks, requirements, notes | yes | yes | yes | yes |
| Create tasks and requirements, link them | yes | yes | yes | no |
| Edit, assign and change status of any task | yes | yes | own tasks only | no |
| Delete tasks or requirements | yes | no | no | no |
| Manage statuses, modules, members | yes | no | no | no |

- `manager` is an organization role (`POST /organizations/:id/members` with `role: "manager"`). It gives `qa` powers in every project of that organization without a `project_members` row, and those projects appear in `GET /projects`. Organization `owner`/`admin` get no project access from their organization role.
- `qa` is a project role (`POST /projects/:id/members` with `role: "qa"`), limited to that project.
- `GET /projects` returns, per project, `myRole` (the caller's effective role: `owner`, `admin`, `qa`, `member`, `viewer`) and `viaManager` (`true` when that role comes only from being organization manager). Clients such as the herdr panel use them to choose role-based views; the backend still enforces every permission.
- When a manager is also a project member, the stronger role applies (owner > admin > qa > member > viewer).
- Migration `1765000000000-AddManagerAndQaRoles` adds both enum values. Its `down` refuses while any member still has a new role.

