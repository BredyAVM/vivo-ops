import type {GroupPlan,MenuOffer} from './play-group-plan';
import type {OrderMenuGraph} from '../brands/order-menu';

type Row = {entryId:string;name:string;kind:string;productId:number|null};
type Catalog = {
  search:(page:number)=>Promise<{rows:Row[];hasNext:boolean}>;
  graph:(id:string)=>Promise<OrderMenuGraph>;
};
const flavors=['Big Tasty','Cheeseburger','Muérdeme','Oklahoma'];
const mismatch = 'Revisa las cuatro hamburguesas, variantes y versiones del menú de Muérdeme.';

// For private draft review only. An adapter may be inactive in products by design.
// Take all ids and revisions from the authorized menu graph, never from the editor.
async function currentBurgers(catalog:Catalog) {
  const choices:Row[]=[];
  for(let page=1;page<=100;page++){
    const {rows,hasNext}=await catalog.search(page);
    choices.push(...rows.filter(r=>r.kind==='burger' && flavors.includes(r.name.trim())));
    if(!hasNext) break;
    if(page===100 || !rows.length) throw Error(mismatch);
  }
  if (choices.length!==4 || new Set(choices.map(c=>c.productId)).size!==4 ||
      new Set(choices.map(c=>c.entryId)).size!==4) throw Error(mismatch);
  return Promise.all(flavors.map(async name=>{
    const choice=choices.find(c=>c.name.trim()===name);
    if(!choice?.entryId || !choice.productId) throw Error(mismatch);
    const graph=await catalog.graph(choice.entryId);
    const entry=graph.entries.find(e=>e.entryId===choice.entryId);
    if (!entry || entry.productId!==choice.productId || entry.document.kind!=='burger' ||
      entry.document.name.trim()!==name || entry.document.archived || !Number.isSafeInteger(entry.revision) || entry.revision<=0)
      throw Error(mismatch);
    for(const count of [1,2])for(const fries of [false,true]) {
      const variants=entry.document.variants.filter(v=>v.burger?.pattyCount===count &&
        (fries ? v.burger.includedFries?.quantity===1 : !v.burger.includedFries));
      if(variants.length!==1)throw Error(mismatch);
    }
    return {entryId:entry.entryId,productId:choice.productId,revision:entry.revision};
  }));
}

export async function bindDraftTerms(plan:GroupPlan,catalog:Catalog,review:boolean):Promise<GroupPlan>{
  const burgers = plan.groups.some(g=>g.menuOffer) ? await currentBurgers(catalog) : [];
  return {...plan,groups:plan.groups.map(g=>{
    if(g.cheque) return {...g,cheque:{version:1,kind:g.cheque.kind,valueCents:400,minimumCents:1500}};
    if(!g.menuOffer) return g;
    const {arm,weekStartsOn,burgers:prior}=g.menuOffer;
    if(!Array.isArray(prior) || ((review||prior.length>0) && (prior.length!==burgers.length ||
      burgers.some((b,i)=>b.entryId!==prior[i]?.entryId || b.revision!==prior[i]?.revision || b.productId!==prior[i]?.productId))))
      throw Error('Cambió el menú. Vuelve a seleccionar la modalidad y revisa la oferta.');
    const menuOffer:MenuOffer={arm,weekStartsOn,burgers};
    return {...g,menuOffer};
  })};
}
