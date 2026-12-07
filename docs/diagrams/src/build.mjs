// Builds docs/diagrams/<name>.svg from every diagrams/<name>.mjs, or only the
// names given as arguments. Exits non-zero when text doesn't fit its shape.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Diagram } from './sketch.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const sources = path.join(here, 'diagrams');
const out = path.resolve(here, '..');

const wanted = new Set(process.argv.slice(2));
const files = fs.readdirSync(sources).filter((f) => f.endsWith('.mjs')).sort();
let problems = 0;
for (const file of files) {
  const name = path.basename(file, '.mjs');
  if (wanted.size && !wanted.has(name)) continue;
  const mod = await import(pathToFileURL(path.join(sources, file)).href);
  const d = new Diagram({ name, ...mod.meta });
  mod.default(d);
  fs.writeFileSync(path.join(out, `${name}.svg`), await d.render());
  for (const w of d.warnings) {
    console.error(`${name}: ${w}`);
    problems++;
  }
  console.log(`wrote ${name}.svg`);
}
if (problems) {
  console.error(`${problems} layout problem(s)`);
  process.exit(1);
}
