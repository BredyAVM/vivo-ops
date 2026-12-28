// Exercise the actual form and submit handler, with a local state adapter.
// No navigation, server actions, network, storage, or live client list.
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
require('node:test')('Premium and audience revision preserve filter dates through form submission',()=>{
 const modules=path.resolve(__dirname,'../../node_modules')
 const read=f=>fs.readFileSync(path.resolve(__dirname,'../..',f),'utf8')

 const ts=require(path.resolve(modules,'typescript'))
 const runtime=require(path.resolve(modules,'react/jsx-runtime'))
 const dates=require(path.resolve(__dirname,'../../src/lib/crm/play-dates.ts'))
 const file='src/app/app/master/plays/MasterPlaysClient.tsx'
 const src=read(file)+'\nexport {PlayDefinitionForm,FilterBoundary};'
 const js=ts.transpileModule(src,{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,
   target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
 let state=[],slot=0
 const hooks={useMemo:f=>f(),useState(initial){
   const i=slot++
   if(!(i in state))state[i]=typeof initial==='function'?initial():initial
   return [state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v}]
 }}
 const imports={
   'react':hooks,'react/jsx-runtime':runtime,'@/lib/crm/play-dates':dates,
   '@/lib/crm/offer-rest':{readOfferRestMode:()=> 'none'},
   '@/lib/crm/coupon':{readCrmCoupon:()=>null,COUPON_FAMILIES:[]},
   '@/lib/crm/play-message':{DEFAULT_GREETING:'Hola'}
 }
 const out={}
 require('node:vm').runInNewContext(js,{require:n=>imports[n]||{},exports:out},{timeout:3000})
 const keys=['firstPurchaseFrom','firstPurchaseTo','lastPurchaseFrom','lastPurchaseTo','lastGiftFrom','lastGiftTo']
 const render=(days,review=false)=>{
   state=[]
   const rules=Object.fromEntries(keys.map((k,i)=>[k.replace(/[A-Z]/g,m=>'_'+m.toLowerCase()),days[i]]))
   const play={id:46,seriesKey:'seasonal',name:'Premium',status:review?'active':'draft',version:1,
     startsAt:'2026-12-09',endsAt:'2026-12-31',messageTemplate:'Prueba',benefits:[],rules}
   let submitted
   function form(){
     slot=0
     return out.PlayDefinitionForm({play,benefits:[],activeAdvisors:[],plays:[],historyProducts:[],
       audienceRevision:review,busy:false,onSubmit:input=>{submitted=input}})
   }
   function controls(){
     const inputs=[]
     function walk(x){
       if(Array.isArray(x))return x.forEach(walk)
       if(!x?.props)return
       if(x.type===out.FilterBoundary)return walk(out.FilterBoundary(x.props))
       if(x.type==='input'||x.type==='textarea')inputs.push(x.props)
       walk(x.props.children)
     }
     walk(form())
     return inputs
   }
   const payload=()=>{
      form().props.onSubmit({preventDefault(){}})
      return keys.map(k=>submitted[k])
   }
   return {controls,payload,message:()=>submitted.messageTemplate}
 }
 const partial=['2025-05-02','2026-06-07','2026-08-04','2026-09-06','2026-01-17','2026-03-26']
 const draft=render(partial)
 assert.deepEqual(draft.payload(),partial)
 const message=draft.controls().find(c=>c.value==='Prueba')
 assert(message)
 message.onChange({target:{value:'Solo cambia el texto'}})
 assert.deepEqual(draft.payload(),partial)
 assert.equal(draft.message(),'Solo cambia el texto')
 assert.equal(draft.controls().filter(x=>x.type==='date'&&partial.includes(x.value)).length,6)

 const exact=draft.controls().find(c=>c.value==='2026-06-07')
 exact.onChange({target:{value:'2026-06-10'}})
 assert.equal(draft.payload()[1],'2026-06-10')
 draft.controls().find(c=>c.value==='2026-06-10').onChange({target:{value:''}})
 assert.equal(draft.payload()[1],'')
 const cleared=draft.controls().filter(c=>c.type==='date'&&(partial.includes(c.value)||!c.value))
 assert.equal(cleared.length,6)
 assert.equal(cleared[1].value,'')
 cleared[1].onChange({target:{value:'2026-06-07'}})
 assert.deepEqual(draft.payload(),partial)
 assert.deepEqual(render(draft.payload()).payload(),partial)
 assert.deepEqual(render(partial,true).payload(),partial)
 const full=['2024-02-01','2024-02-29','2026-04-01','2026-04-30','2026-12-01','2026-12-31']
 const monthly=render(full)
 assert.deepEqual(monthly.payload(),full)
 const fields=monthly.controls().filter(c=>c.type==='month')
 assert.equal(fields.length,6)
 fields[1].onChange({target:{value:'2025-02'}})
 assert.equal(monthly.payload()[1],'2025-02-28')
 assert.deepEqual(render(['','2026-06','','','','']).payload(),['','2026-06-30','','','',''])
 assert.deepEqual(render([]).payload(),Array(6).fill(''))
})
