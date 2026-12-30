import test from 'node:test'
import {PGlite} from '@electric-sql/pglite'
import {verify} from './b3-db-fixture.mjs'
test('B3 private preferences, eligibility, ownership, compensation and replay',async()=>{
  const db=new PGlite()
  try {await verify(db)} finally {await db.close()}
})
