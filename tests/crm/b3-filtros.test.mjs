import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { verify } from './b3-filtros-fixture.mjs';

test('B3 · filtro de grupos y Jugadas tradicionales, altas y seguimiento',async t=>{
  const db=new PGlite();
  try { await verify(db,t); } finally { await db.close(); }
});
