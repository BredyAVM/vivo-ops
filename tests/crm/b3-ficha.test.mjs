import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import React from 'react';
import * as jsx from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as contract from '../../src/lib/crm/contact-preference.ts';
import * as playWork from '../../src/lib/daily-tasks/play-work.ts';
import * as preferenceOutreach from '../../src/lib/crm/preference-outreach.ts';

const dir = '../../src/app/app/advisor/clients/[id]/';
const source = new Map();
function load(fileName, mocks, env) {
  if (!source.has(fileName)) source.set(fileName, ts.transpileModule(
    readFileSync(new URL(dir + fileName, import.meta.url), 'utf8'),
    { fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } },
  ).outputText);
  const exports = {};
  const dependencies = { react: React, 'react/jsx-runtime': jsx, '@/lib/crm/contact-preference': contract, ...mocks };
  runInNewContext(source.get(fileName), {
    crypto, exports, process: { env }, require: id => dependencies[id],
    FormData: class { constructor(data) { this.get = key => data[key] ?? null; } },
  });
  return exports;
}

const assignmentUpdatedAt = '2026-12-30T12:15:00.000327+00:00';
const owner = randomUUID();
const client = 42;
const states = ['vivo','muerdeme'].flatMap(brand =>
  ['whatsapp','instagram','call','in_person'].map(channel => ({brand, channel, state:'default'})));
const profile = {client, owner, assignmentUpdatedAt, lastChoice:0, excluded:false, history:[], states};
const request = {
  client, assignmentUpdatedAt, lastChoice:0, request:randomUUID(), command:'withdraw',
  brand:'vivo', channel:'whatsapp', purpose:'campaign', reference:null,
};
const active = { VIVO_CRM_PREFERENCES: '1' };
function fixture({
  env = active, roles = ['advisor'], view = profile, eligible = true, reserved = false,
  receipt = input => ({...input, sequence:1, saved:true}),
} = {}) {
  const calls = [];
  const supabase = {
    async rpc(name, args) {
      if (name === 'crm_advisor_client_profile_v1') return { data:{
        generated_at:assignmentUpdatedAt, client:{id:client, full_name:'Ficha simulada', phone:'ficticio'},
        metrics:{}, classification:{}, pending_orders:[], recent_activity:[],
      }};
      calls.push([name, structuredClone(args)]);
      if (name === 'crm_preference_record_v1') return { data:receipt(args.p_input) };
      if (name === 'crm_preference_check_v1') return { data:eligible };
      if (name === 'crm_preference_profile_v1') return { data:view };
      throw new Error('RPC inesperada');
    },
    from(table) {
      const rows = {
        crm_play_members: [{id:4, play_id:2, workflow_status:'assigned', benefit_status:'available',
          play:{id:2,name:'Jugada ficticia',status:'active',message_template:'plantilla',greeting_template:'saludo'}}],
        crm_play_redemptions: reserved ? [{play_member_id:4, status:'reserved', order_id:25}] : [],
        crm_play_no_apply_requests: null,
      };
      const query = {data:table in rows ? rows[table] : []};
      for (const method of ['select','eq','in','limit','maybeSingle','order']) query[method] = () => query;
      return query;
    },
  };
  const ctx = {roles,user:{id:owner},supabase};
  const auth = {getAuthContext:async()=>ctx,requireAuthContext:async()=>ctx};
  const actions = load('preference-actions.ts', {'@/lib/auth':auth}, env);
  const ui = load('ContactPreference.tsx', {
    'next/navigation':{useRouter:()=>({})}, './preference-actions':actions,
  }, env);
  const panel = load('PreferencePanel.tsx', {'./ContactPreference':ui}, env);
  const empty = () => null;
  const page = load('page.tsx', {
    '@/lib/daily-tasks/play-work':playWork, '@/lib/crm/preference-outreach':preferenceOutreach,
    '@/lib/auth':auth, './PreferencePanel':panel, './preference-actions':actions,
    'next/link':{default:({children,href})=>React.createElement('a',{href},children)},
    '@/lib/crm/play-message':{firstName:()=>'',renderPlayMessage:()=> 'saludo'},
    '@/lib/phone/normalize-phone':{normalizePhoneDetailed:()=>({e164:'+ficticio'})},
    '@/lib/crm/play-conditions':{playLastDayLabel:()=>''},
    '../../advisor-ui':{SectionCard:({children})=>children, EmptyBlock:empty, PageIntro:empty, StatusBadge:empty, MetricCard:empty},
    '../../plays/PlayConditionsCard':{default:empty}, './ClientBenefitSelector':{default:empty},
    './ClientFollowUpPanel':{default:()=> 'Seguimiento disponible'}, './ClientNoApplyRequest':{default:empty},
    './PlayMessageCard':{default:p=> 'Propuesta '+p.clientId+' '+p.validatePreference},
    './WhatsAppContactButton':load('WhatsAppContactButton.tsx', {'./actions':{}}, env),
  }, env);
  return {...actions, calls, ctx, panel,
    html:async()=>renderToStaticMarkup(await page.default({params:{id:client}}))};
}

test('B3 apagado conserva el saludo tradicional y evita toda consulta y escritura de preferencias', async () => {
  const f = fixture({env:{}});
  const html = await f.html();
  assert.match(html,/\?text=saludo/);
  assert.match(html,/Iniciar contacto/);
  assert.doesNotMatch(html,/Preferencias de contacto/);
  assert.equal(await f.savePreference(request), null);
  assert.equal(await f.verifyOutreach(42,4), false);
  assert.deepEqual(f.calls,[]);
});

test('Ficha de asesor por defecto, sin crear permiso ni contabilizar la apertura ordinaria', async () => {
  const f = fixture();
  const html = await f.html();
  assert.match(html,/Puede recibir propuestas/);
  assert.match(html,/Propuesta 42 true/);
  assert.match(html,/Seguimiento disponible/);
  assert.match(html,/Abrir WhatsApp/);
  assert.doesNotMatch(html,/\?text=|Iniciar contacto|Aceptó promociones/);
  assert.deepEqual(f.calls,[
    ['crm_preference_profile_v1',{p_client:42}],
    ['crm_preference_check_v1',{p_client:42,p_member:4,p_channel:'whatsapp',p_purpose:'campaign',p_brand:'vivo'}],
  ]);
});

test('Rechazo con alcance preciso, historial y valoración global independientes', async () => {
  const history = [{at:assignmentUpdatedAt,advisor:'Asesor de prueba',brand:'vivo',channel:'whatsapp',command:'withdraw'}];
  for (const row of states) {
    const view = {...profile, lastChoice:1, history, states:states.map(s=>s===row?{...s,state:'withdrawn'}:s)};
    const html = await fixture({view}).html();
    assert.match(html,/Asesor de prueba/);
    assert.match(html,/No desea recibir promociones/);
    assert.equal(html.includes('Propuesta 42'), !(row.brand==='vivo' && row.channel==='whatsapp'));
  }
  const html = await fixture({view:{...profile,excluded:true}}).html();
  assert.match(html,/Fuera de todas las Jugadas/);
  assert.match(html,/Quitar exclusión de Jugadas/);
  assert.doesNotMatch(html,/Propuesta 42|Seguimiento disponible|Puede recibir propuestas/);
});

test('Lectura incompleta, titular anterior, miembro obsoleto y caída de servicio pausan lanzamientos y mantienen atención', async () => {
  for (const input of [{view:null},{view:{...profile,owner:randomUUID()}},{view:{...profile,client:999}},
    {view:{...profile,states:states.slice(1)}},{view:{...profile,states:states.map(()=>states[0])}},
    {eligible:false},{eligible:'true'},{roles:['master']}]) {
    const html = await fixture(input).html();
    assert.match(html,/Abrir WhatsApp/);
    assert.match(html,/Crear pedido/);
    assert.doesNotMatch(html,/\?text=|Propuesta 42|Seguimiento disponible|Iniciar contacto/);
  }
  const html = await fixture({view:null,reserved:true}).html();
  assert.match(html,/Beneficio reservado/);
  assert.match(html,/href="\/app\/advisor\/orders\/25"/);
});

test('Comando firmado por la sesión del asesor, versión exacta y recibo verificable', async () => {
  const f = fixture();
  assert.deepEqual(structuredClone(await f.savePreference({...request,actor:'intruso'})),{command:'withdraw',sequence:1});
  assert.deepEqual(f.calls,[['crm_preference_record_v1',{p_input:request}]]);
  for (const patch of [{request:'falso'},{command:'exclude'},{sequence:0},{saved:false},{brand:'muerdeme'}]) {
    assert.equal(await fixture({receipt:p=>({...p,saved:true,sequence:1,...patch})}).savePreference(request),null);
  }
  assert.equal(await fixture({receipt:()=>null}).savePreference(request),null);
  assert.equal(await fixture({receipt:()=>{throw Error()}}).savePreference(request),null);
});

test('Sin rol, canal admitido, alcance o revisión íntegra no se escribe', async () => {
  const f = fixture({roles:['master']});
  assert.equal(await f.savePreference(request),null);
  assert.equal(await f.verifyOutreach(42,4),false);
  assert.deepEqual(f.calls,[]);
  const g = fixture();
  for (const patch of [{lastChoice:-1},{assignmentUpdatedAt:'inválido'},{command:'exclude'},{command:'affirm'},
    {channel:'other'},{command:'resume'},{request:null}]) {
    assert.equal(await g.savePreference({...request,...patch}),null);
  }
  assert.deepEqual(g.calls,[]);
});
