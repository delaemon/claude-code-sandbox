// Role files (factory/agents/*.md): frontmatter + prompt body. Pure parsing.
//   ---
//   name: reviewer
//   purpose: ...
//   model: reviewer            # key into engines.models
//   allowedTools: [Read, Grep, Glob, Bash(git diff:*)]
//   maxTurns: 20
//   output: {"verdict":"approve|request_changes", ...}
//   ---
export interface RoleDef {
  name: string; purpose: string; model: string; allowedTools: string[];
  maxTurns?: number; output: string; body: string;
}

export function parseRole(text: string, source = 'role'): RoleDef {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error(`${source}: missing frontmatter`);
  const fm: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z][\w-]*):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim();
  }
  const list = (s: string | undefined) => {
    if (!s) return [];
    const inner = s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s;
    // Split on commas not inside parentheses, so Bash(git diff:*) survives.
    const out: string[] = []; let depth = 0; let cur = '';
    for (const ch of inner) {
      if (ch === '(') depth++; else if (ch === ')') depth--;
      if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out.filter(Boolean);
  };
  for (const k of ['name', 'purpose', 'model', 'output']) if (!fm[k]) throw new Error(`${source}: frontmatter missing ${k}`);
  return {
    name: fm.name, purpose: fm.purpose, model: fm.model,
    allowedTools: list(fm.allowedTools),
    maxTurns: fm.maxTurns ? Number(fm.maxTurns) : undefined,
    output: fm.output, body: m[2].trim(),
  };
}
