import { muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 720,
  title: 'Queries, migrations and SQLite',
  description: 'SQL queries are generated into Go once by sqlc, using the migrations as its schema. The store wraps the generated code with transactions and revisions. It opens two pools on one SQLite file: a writer with one connection, used by the workers, the scheduler and the fleet, and four read-only connections for the web UI, the JSON API, stats and agents\' long polls. goose applies the embedded migrations at start, after the controller writes a backup; backups are made with VACUUM INTO and include the CA key. Tests run every query against a real database; CI checks the generated code with sqlc diff. PostgreSQL can be added later with its own migrations and generated code.',
};

export default function (d) {
  d.text(40, 36, 'Storage', { size: 30, anchor: 'start' });
  d.text(40, 68, 'Plain SQL, generated into Go once, run on one SQLite file.', { size: 17, anchor: 'start', fill: muted });

  const queries = d.note({ x: 40, y: 120, w: 210, h: 86, text: 'queries/*.sql\nplain SQL', size: 16 });
  const sqlc = d.box({ x: 300, y: 125, w: 150, h: 76, color: 'gray', label: 'sqlc generate', sub: 'sqlite engine', size: 18 });
  const gen = d.box({ x: 500, y: 125, w: 210, h: 76, color: 'white', label: 'db/ (generated Go)', sub: 'committed; sqlc diff in CI', size: 18 });
  const store = d.box({ x: 760, y: 118, w: 250, h: 90, color: 'blue', label: 'Store', sub: 'transactions, revisions,\nconditional updates', size: 20 });
  d.arrow(queries, sqlc);
  d.arrow(sqlc, gen);
  d.arrow(gen, store);

  const migrations = d.note({ x: 250, y: 255, w: 250, h: 80, text: 'migrations/*.sql', size: 16 });
  d.arrow(migrations, sqlc, { fromSide: 'top', toSide: 'bottom', label: 'its schema', labelDx: 44, labelDy: 0 });
  const goose = d.box({ x: 245, y: 400, w: 260, h: 70, color: 'yellow', label: 'goose', sub: 'embedded; at start, after a backup', size: 19 });
  d.arrow(migrations, goose, { fromSide: 'bottom', toSide: 'top' });

  const writer = d.box({ x: 640, y: 270, w: 220, h: 96, color: 'blue', label: 'writer', sub: '1 connection: workers,\nscheduler, agent reports', size: 19 });
  const readers = d.box({ x: 900, y: 270, w: 330, h: 96, color: 'green', label: 'readers', sub: '4 read-only connections: UI, API,\nstats, agents\' long polls', size: 19 });
  d.arrow(store, writer, { fromSide: 'bottom', fromT: 0.25, toSide: 'top', toT: 0.5 });
  d.arrow(store, readers, { fromSide: 'bottom', fromT: 0.8, toSide: 'top', toT: 0.35 });

  const sqlite = d.cylinder({ x: 760, y: 440, w: 300, h: 140, label: 'state.db', sub: 'WAL, synchronous=FULL, local disk', size: 21 });
  d.arrow(writer, sqlite, { fromSide: 'bottom', toSide: 'top', toT: 0.3, label: 'one at a time', labelDx: -62, labelDy: 0 });
  d.arrow(readers, sqlite, { fromSide: 'bottom', fromT: 0.3, toSide: 'top', toT: 0.75, label: 'alongside it', labelDx: 60, labelDy: 0 });
  d.arrow(goose, sqlite, { fromSide: 'right', toSide: 'left', toT: 0.45 });
  const backup = d.note({ x: 1090, y: 462, w: 160, h: 96, text: 'backup:\nVACUUM INTO,\nCA key included', size: 16 });
  d.arrow(sqlite, backup, { fromSide: 'right', fromT: 0.55, toSide: 'left', dashed: true });

  d.box({
    x: 40, y: 520, w: 470, h: 180, color: 'green', label: 'what keeps it honest', size: 18, labelY: 544, radius: 12,
    items: [
      '\u2022 tests run every query against a real database',
      '\u2022 every query is prepared in tests, called or not',
      '\u2022 schema changes only add tables, columns, indexes',
      '\u2022 times are Unix milliseconds passed in from Go',
      '\u2022 one transaction takes at most one revision, first',
    ],
  });
  d.box({ x: 640, y: 620, w: 590, h: 80, color: 'none', dashed: true, label: 'PostgreSQL later, if people need it', sub: 'its own migrations and generated code; the design stays the same', size: 18, radius: 12 });
}
