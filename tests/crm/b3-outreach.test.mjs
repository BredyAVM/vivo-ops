import test from 'node:test'
import assert from 'node:assert/strict'
import {allowedOutreach, checkedOutreach, unavailable} from '../../src/lib/crm/preference-outreach.ts'

test('B3 · lectura de todos los participantes sin duplicados, con lotes limitados',async()=>{
  const ids=Array.from({length:508},(_,i)=>i+1)
  const lengths=[]
  const allowed=await allowedOutreach([...ids,NaN,5,0], async batch=>{
    lengths.push(batch.length)
    return batch.filter(id=>id%2===0)
  })
  assert.deepEqual(lengths,[250,250,8])
  assert.deepEqual([...allowed], ids.filter(id=>id%2===0))
  assert.equal(await allowedOutreach(ids, async batch=>batch[0]>250?null:batch),null)
  assert.equal(await allowedOutreach(ids, async ()=>[509]),null)
  assert.equal(await allowedOutreach(ids, async ()=>{throw Error()}),null)
})
test('B3 · verificar antes de entregar la URL y cerrar la ventana vacía ante fallo o negativa',async()=>{
  const events=[]
  const tab={closed:false,opener:{},close(){events.push('close')},location:{replace(url){events.push(url)}}}
  globalThis.window={open(url){events.push(url);return tab}}
  try{
    assert.equal(await checkedOutreach(async()=>{events.push('check');return true},'local'),null)
    assert.deepEqual(events.splice(0),['about:blank','check','local'])
    assert.equal(tab.opener,null)
    for(const deny of [async()=>false,async()=>{throw Error()}]){
      assert.equal(await checkedOutreach(deny,'local'),unavailable)
      assert.deepEqual(events.splice(0),['about:blank','close'])
      assert.equal(await checkedOutreach(deny),unavailable)
      assert.deepEqual(events,[])
    }
    globalThis.window.open=()=>null
    assert.match(await checkedOutreach(async()=>true,'local'),/emergentes/)
  }finally{delete globalThis.window}
})
