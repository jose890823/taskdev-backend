import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { UpdateTaskDto } from './update-task.dto';

const titleErrors = (body: Record<string, unknown>) =>
  validateSync(plainToInstance(UpdateTaskDto, body)).filter(
    (error) => error.property === 'title',
  );

describe('UpdateTaskDto title', () => {
  it('rejects an empty or blank title', () => {
    expect(titleErrors({ title: '' })).toHaveLength(1);
    expect(titleErrors({ title: '   ' })).toHaveLength(1);
    expect(
      Object.values(titleErrors({ title: ' ' })[0].constraints ?? {}),
    ).toContain('El titulo no puede estar vacio');
  });

  it('accepts a title, or no title at all', () => {
    expect(titleErrors({ title: 'Implementar login' })).toHaveLength(0);
    expect(titleErrors({ priority: 'high' })).toHaveLength(0);
  });
});
