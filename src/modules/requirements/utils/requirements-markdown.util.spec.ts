import { RequirementType } from '../entities/requirement.entity';
import {
  MAX_IMPORTED_TITLE_LENGTH,
  parseRequirementsMarkdown,
} from './requirements-markdown.util';

describe('parseRequirementsMarkdown', () => {
  it('reads bold list items like the project requirements document', () => {
    const result = parseRequirementsMarkdown(
      [
        '## 4. Requisitos funcionales',
        '',
        '- **RF-R01** Crear, editar y eliminar requisitos.',
        '- **RNF-R01** Mismas reglas de acceso que las tareas.',
      ].join('\n'),
    );

    expect(result.requirements).toEqual([
      {
        code: 'RF-R01',
        type: RequirementType.FUNCTIONAL,
        title: 'Crear, editar y eliminar requisitos.',
        line: 3,
      },
      {
        code: 'RNF-R01',
        type: RequirementType.NON_FUNCTIONAL,
        title: 'Mismas reglas de acceso que las tareas.',
        line: 4,
      },
    ]);
  });

  it.each([
    ['RF-01 Crear usuarios', 'Crear usuarios'],
    ['RF-01: Crear usuarios', 'Crear usuarios'],
    ['RF-01 - Crear usuarios', 'Crear usuarios'],
    ['RF-01 — Crear usuarios', 'Crear usuarios'],
    ['1. RF-01 Crear usuarios', 'Crear usuarios'],
    ['* `RF-01` Crear usuarios', 'Crear usuarios'],
    ['### RF-01: Crear usuarios', 'Crear usuarios'],
    ['> RF-01. Crear usuarios', 'Crear usuarios'],
    ['- [ ] **RF-01**: Crear *usuarios* nuevos', 'Crear usuarios nuevos'],
    ['- rf-01 crear usuarios', 'crear usuarios'],
  ])('parses %p', (line, title) => {
    const [parsed] = parseRequirementsMarkdown(line).requirements;
    expect(parsed).toMatchObject({ code: 'RF-01', title });
  });

  it('takes the first cell after the code in a table row', () => {
    const result = parseRequirementsMarkdown(
      [
        '| Codigo | Descripcion | Prioridad |',
        '|---|---|---|',
        '| RNF-02 | Tiempo de respuesta < 2 s | Alta |',
        '| **RF-03** | Exportar a PDF | Media |',
      ].join('\n'),
    );

    expect(result.requirements.map((r) => [r.code, r.title])).toEqual([
      ['RNF-02', 'Tiempo de respuesta < 2 s'],
      ['RF-03', 'Exportar a PDF'],
    ]);
  });

  it('ignores codes that do not start the line and non RF/RNF codes', () => {
    const result = parseRequirementsMarkdown(
      [
        'Este parrafo menciona RF-01 de pasada.',
        '- SEC-01 Cifrado en reposo',
        '- TSK-260218-B0F3 tarea',
        '- RFX-01 no es un requisito',
      ].join('\n'),
    );

    expect(result.requirements).toEqual([]);
  });

  it('keeps the first occurrence of a duplicated code and reports the rest', () => {
    const result = parseRequirementsMarkdown(
      ['- RF-01 Primero', '- rf-01 Repetido'].join('\n'),
    );

    expect(result.requirements).toHaveLength(1);
    expect(result.requirements[0].title).toBe('Primero');
    expect(result.duplicates).toEqual([{ code: 'RF-01', line: 2 }]);
  });

  it('reports codes without a title', () => {
    const result = parseRequirementsMarkdown('- **RF-01**\n| RF-02 |  |');

    expect(result.requirements).toEqual([]);
    expect(result.withoutTitle).toEqual([
      { code: 'RF-01', line: 1 },
      { code: 'RF-02', line: 2 },
    ]);
  });

  it('handles CRLF line endings', () => {
    const result = parseRequirementsMarkdown('- RF-01 Uno\r\n- RF-02 Dos\r\n');

    expect(result.requirements.map((r) => [r.code, r.title, r.line])).toEqual([
      ['RF-01', 'Uno', 1],
      ['RF-02', 'Dos', 2],
    ]);
  });

  it('truncates very long titles to the column size', () => {
    const [parsed] = parseRequirementsMarkdown(
      `- RF-01 ${'a'.repeat(MAX_IMPORTED_TITLE_LENGTH + 50)}`,
    ).requirements;

    expect(parsed.title).toHaveLength(MAX_IMPORTED_TITLE_LENGTH);
  });

  it('returns nothing for an empty document', () => {
    expect(parseRequirementsMarkdown('')).toEqual({
      requirements: [],
      duplicates: [],
      withoutTitle: [],
    });
  });
});
