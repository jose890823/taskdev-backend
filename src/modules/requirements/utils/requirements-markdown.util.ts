import { RequirementType } from '../entities/requirement.entity';
import {
  REQUIREMENT_CODE_MAX_LENGTH,
  inferRequirementType,
} from './requirement-code.util';

export interface ParsedRequirement {
  code: string;
  type: RequirementType;
  title: string;
  /** 1-based line number in the source document. */
  line: number;
}

export interface MarkdownParseResult {
  requirements: ParsedRequirement[];
  /** Codes that appeared more than once; only the first occurrence is kept. */
  duplicates: { code: string; line: number }[];
  /** Lines with a code but no title. */
  withoutTitle: { code: string; line: number }[];
}

export const MAX_IMPORTED_TITLE_LENGTH = 500;

/**
 * A requirement line starts (after list, table, heading or emphasis markup)
 * with an RF-/RNF- code followed by its title, e.g.:
 *   - **RF-01** Crear usuarios
 *   | RNF-02 | Tiempo de respuesta < 2 s |
 *   ### RF-03: Exportar a PDF
 */
const LINE_PATTERN =
  /^[\s>#*\-+|`_[\]0-9.)]*\b(RN?F-[A-Z0-9]+(?:-[A-Z0-9]+)*)\b[\s*_`\]]*[:.|\-–—)]*\s*(.*)$/i;

function cleanTitle(raw: string): string {
  return raw
    .replace(/\|/g, ' ')
    .replace(/\*\*|__|`/g, '')
    .replace(/(^|\s)[*_](\S)/g, '$1$2')
    .replace(/(\S)[*_](\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_IMPORTED_TITLE_LENGTH);
}

/** In a table row, the title is the first non-empty cell after the code. */
function tableTitle(row: string, code: string): string {
  const cells = row.split('|').map((cell) => cell.trim());
  const codeIndex = cells.findIndex((cell) =>
    cell.replace(/[*_`]/g, '').toUpperCase().startsWith(code),
  );
  const rest = cells.slice(codeIndex + 1).filter(Boolean);
  return rest[0] ?? '';
}

/** Extract RF/RNF requirements from a Markdown document. */
export function parseRequirementsMarkdown(
  markdown: string,
): MarkdownParseResult {
  const result: MarkdownParseResult = {
    requirements: [],
    duplicates: [],
    withoutTitle: [],
  };
  const seen = new Set<string>();
  const lines = markdown.split(/\r?\n/);

  lines.forEach((text, index) => {
    const match = LINE_PATTERN.exec(text);
    if (!match) return;
    const code = match[1].toUpperCase();
    if (code.length > REQUIREMENT_CODE_MAX_LENGTH) return;
    const type = inferRequirementType(code);
    if (!type) return;
    const line = index + 1;
    const title = cleanTitle(
      text.trim().startsWith('|') ? tableTitle(text, code) : match[2],
    );
    if (!title) {
      result.withoutTitle.push({ code, line });
      return;
    }
    if (seen.has(code)) {
      result.duplicates.push({ code, line });
      return;
    }
    seen.add(code);
    result.requirements.push({ code, type, title, line });
  });

  return result;
}
