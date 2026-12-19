import { TEMPLATES } from '../assignments/templates.js';
import { findHints } from '../assignments/hints.js';
for (const t of TEMPLATES as any[]) for (const h of findHints(t.draft)) console.log(t.id, h.path, '|', h.sentence);
