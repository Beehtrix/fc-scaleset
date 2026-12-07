import { muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 720,
  title: 'Queries, migrations and the two engines',
  description: 'One set of SQL queries is generated into Go once by sqlc, using the PostgreSQL migrations as its schema. The store wraps the generated code with transactions and revisions, and runs it on SQLite (rewriting $1 to ?1) or PostgreSQL. goose applies each engine\'s embedded migrations at start. Tests prepare every query on both engines, run one conformance suite on both, and compare the migrated schemas; CI checks the generated code with sqlc diff.',
};

export default function (d) {
  d.text(40, 36, 'Storage', { size: 30, anchor: 'start' });
  d.text(40, 68, 'One set of queries, generated once, run on either engine.', { size: 17, anchor: 'start', fill: muted });

  const queries = d.note({ x: 40, y: 120, w: 210, h: 86, text: 'queries/*.sql\nportable SQL,\none set for both', size: 16 });
  const sqlc = d.box({ x: 300, y: 125, w: 150, h: 76, color: 'gray', label: 'sqlc generate', sub: 'postgresql engine', size: 18 });
  const gen = d.box({ x: 500, y: 125, w: 210, h: 76, color: 'white', label: 'db/ (generated Go)', sub: 'committed; sqlc diff in CI', size: 18 });
  const store = d.box({ x: 760, y: 118, w: 250, h: 90, color: 'blue', label: 'Store', sub: 'transactions, revisions,\nconditional updates', size: 20 });
  const ctl = d.box({ x: 1060, y: 125, w: 180, h: 76, color: 'blue', label: 'controller', size: 20 });
  d.arrow(queries, sqlc);
  d.arrow(sqlc, gen);
  d.arrow(gen, store);
  d.arrow(store, ctl, { head: 'both' });

  const pgm = d.note({ x: 300, y: 262, w: 250, h: 70, text: 'migrations/postgres/*.sql', size: 16 });
  const slm = d.note({ x: 40, y: 262, w: 220, h: 70, text: 'migrations/sqlite/*.sql', size: 16 });
  d.arrow(pgm, sqlc, { fromSide: 'top', fromT: 0.3, toSide: 'bottom', toT: 0.5, label: 'its schema', labelDx: 44, labelDy: 0 });
  const goose = d.box({ x: 170, y: 400, w: 260, h: 70, color: 'yellow', label: 'goose', sub: 'embedded; migrates at start', size: 19 });
  d.arrow(slm, goose, { fromSide: 'bottom', toSide: 'top', toT: 0.25 });
  d.arrow(pgm, goose, { fromSide: 'bottom', toSide: 'top', toT: 0.75 });

  const sqlite = d.cylinder({ x: 560, y: 470, w: 230, h: 130, label: 'SQLite (default)', sub: 'modernc.org/sqlite, pure Go', size: 19 });
  const pg = d.cylinder({ x: 860, y: 470, w: 230, h: 130, label: 'PostgreSQL', sub: 'pgx through database/sql', size: 19 });
  d.arrow(store, sqlite, { fromSide: 'bottom', fromT: 0.3, toSide: 'top', toT: 0.6, label: '$1, bound by number', labelDx: -78, labelDy: 0 });
  d.arrow(store, pg, { fromSide: 'bottom', fromT: 0.75, toSide: 'top', toT: 0.4, label: 'as generated', labelDx: 58, labelDy: 0 });
  d.arrow(goose, sqlite, { fromSide: 'right', fromT: 0.4, toSide: 'left', toT: 0.45 });
  d.arrow(goose, pg, { fromSide: 'right', fromT: 0.75, toSide: 'bottom', toT: 0.5, via: [{ x: 530, y: 452 }, { x: 530, y: 672 }, { x: 975, y: 672 }], dashed: true });
  d.text(752, 694, 'whichever engine database in the config names', { size: 15, fill: muted });

  d.box({
    x: 40, y: 520, w: 470, h: 180, color: 'green', label: 'what keeps both engines honest', size: 18, labelY: 544, radius: 12,
    items: [
      '\u2022 every query is prepared on both engines in tests',
      '\u2022 one conformance suite on both (PostgreSQL in CI)',
      '\u2022 the migrated schemas are compared, table by table',
      '\u2022 TEXT, BIGINT, BOOLEAN, DOUBLE PRECISION only',
      '\u2022 times are Unix milliseconds passed in from Go',
    ],
  });
}
