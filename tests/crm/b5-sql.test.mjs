import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { verify } from './b5-sql-fixture.mjs';

test('B5 • SQL aislado · permisos, paridad, exclusiones, ajustes, versiones y apagado',async ()=>{
  const db=new PGlite();
  try { await verify(db); } finally { await db.close(); }
});
