// PFBS CRM — Supabase Edge Function "crm-connector" (Arturo 12/8): the voice connector.
// A small MCP server (Streamable HTTP, JSON responses, no sessions) that Claude connects to as a custom connector.
// After a site walk, a salesperson talks to Claude hands-free; Claude finds the building in the CRM, asks the bid-sheet
// questions, reads everything back, and saves a DRAFT proposal (Estimating, no prices) for the estimator to price.
//
// URL given to Claude:  https://<project>.supabase.co/functions/v1/crm-connector/<personal key>
// Each person gets their own key (SQL update 046: connector_key_new). The key only reaches the vc_* database functions,
// which show what that person sees in the CRM and never prices. Turn a key off with connector_key_revoke.
// Deploy with "Verify JWT" OFF (Claude does not send a Supabase sign-in; the key in the URL is the sign-in).
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const SERVER = { name: 'PFBS Proposal Desk', version: '1.0.0' };
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const INSTRUCTIONS = `PF Building Services' CRM (Proposal Desk). Use it to turn a salesperson's site walk into a DRAFT proposal.
The person is usually DRIVING and talking by voice: keep every question short, one at a time, and never ask them to read or tap.
Flow: 1) ask for the service(s) and the address with the city; 2) find_building and READ BACK the match (client + address) and wait for a yes;
if nothing matches, ask for the client name and spell-check the street; 3) get_building to see past work at that address and reuse its scope wording;
4) ask the bid-sheet questions for the service (below), one at a time; 5) read back the scope lines, add-ons, exclusions and measurements;
6) only after a clear yes, save_draft_proposal, then say the PFBS number.
NEVER price, estimate cost, or suggest a rate: the estimator prices every proposal in the CRM, and a senior estimator reviews it before it goes out.
Never tell anyone crew size or hours. Call priced offers "proposals", never "estimates".
Bid-sheet questions: Window cleaning: exterior / interior / both, floors, number of drops, access (roof anchors, davits, boom lift, bosun chair, ladder),
roof power outlet 3- or 4-prong, swing stage motor 1- or 2-wire if used, screens, frames/sills, hard-water stains, how often.
Pressure washing: areas and approx. square feet, surface (concrete, pavers…), gum / oil stains, water source, night or weekend work, how often.
Solar panel cleaning: panel count, roof or carport, how hard the access is, water source, how often.
Janitorial: cleanable square feet, nights per week, restrooms / kitchens, supplies by client or PF, day porter needed, start date.
Gutter cleaning: linear feet, stories, downspouts, debris (light / normal / heavy).
Gates & doors: what is broken or being replaced (roll-up door, closer, electric strike…), size / model if seen, access hours.
Always ask: point of contact on site, access / parking / hours limits, anything the client asked for, and anything NOT included.`;

const TOOLS = [
  {
    name: 'find_building',
    description: 'Find a building / client in the CRM by spoken address or name (any order, e.g. "2120 Berkeley Way Berkeley" or "Pacific Place"). Returns up to 8 matches with property_id. Read the best match back to the user before using it.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'Address and/or building or client name, as said' } }, required: ['query'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_building',
    description: 'Client, building contact, notes and past proposals (service, status, scope wording; never prices) for one building. Use the past scope wording when drafting.',
    inputSchema: { type: 'object', properties: { property_id: { type: 'string' } }, required: ['property_id'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'save_draft_proposal',
    description: 'Save a DRAFT proposal (status Estimating, NO prices) after the user confirmed the read-back. Use property_id from find_building, or client_name + site_address for a building not in the CRM. One line per service; tasks are the scope bullets; add-ons (screens, extra pressure washing…) get addon=true. Returns the PFBS number.',
    inputSchema: {
      type: 'object',
      properties: {
        property_id: { type: 'string' },
        client_name: { type: 'string', description: 'Only when the building is not in the CRM' },
        site_address: { type: 'string', description: 'Only when the building is not in the CRM' },
        contact_name: { type: 'string', description: 'On-site point of contact, if new' },
        service: { type: 'string', enum: ['Window Cleaning', 'Pressure Wash', 'Solar Panel Cleaning', 'Gates & Doors', 'Janitorial', 'Gutter Cleaning', ''] , description: 'Main service; empty for multiple' },
        frequency: { type: 'string', description: 'One-time, Monthly, Quarterly, Semi-annual, Annual…' },
        lines: {
          type: 'array', minItems: 1,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'e.g. "Exterior window cleaning"' },
              tasks: { type: 'array', items: { type: 'string' }, description: 'Scope bullets, including exclusions ("Atrium glass not included")' },
              addon: { type: 'boolean', description: 'Optional add-on the client may accept' },
              frequency: { type: 'string' },
              service: { type: 'string' },
            },
            required: ['title'],
          },
        },
        measurements: { type: 'string', description: 'Drops, floors, sq ft, panels, linear ft… as told' },
        walk_notes: { type: 'string', description: 'Access, parking, hours, client requests, anything else from the walk' },
      },
      required: ['lines'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  },
];

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, accept',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};
const reply = (b: unknown, status = 200) => new Response(b === null ? null : JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const ok = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });
const err = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const text = (o: unknown, isError = false) => ({ content: [{ type: 'text', text: typeof o === 'string' ? o : JSON.stringify(o, null, 1) }], isError });

async function callTool(token: string, name: string, a: Record<string, unknown>) {
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { auth: { persistSession: false } });
  const run = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data;
  };
  if (name === 'find_building') {
    const rows = await run('vc_find', { p_token: token, p_query: String(a.query || '') });
    return text(rows?.length ? rows : 'No building matched. Ask for the client name, or check the street spelling, then try again; or save the draft with client_name + site_address.');
  }
  if (name === 'get_building') return text(await run('vc_property', { p_token: token, p_property: String(a.property_id || '') }));
  if (name === 'save_draft_proposal') {
    const d = { ...a }; delete (d as Record<string, unknown>).amount; delete (d as Record<string, unknown>).price;
    return text(await run('vc_draft', { p_token: token, d }));
  }
  throw new Error(`Unknown tool: ${name}`);
}

async function handle(token: string, m: { id?: unknown; method?: string; params?: Record<string, unknown> }) {
  const id = m?.id;
  switch (m?.method) {
    case 'initialize': {
      const want = String(m.params?.protocolVersion || '');
      return ok(id, { protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: SERVER, instructions: INSTRUCTIONS });
    }
    case 'ping': return ok(id, {});
    case 'tools/list': return ok(id, { tools: TOOLS });
    case 'tools/call': {
      const p = m.params || {};
      try { return ok(id, await callTool(token, String(p.name || ''), (p.arguments || {}) as Record<string, unknown>)); }
      catch (e) { return ok(id, text(`Could not do that: ${(e as Error).message}`, true)); }
    }
    default:
      if (id === undefined) return null;   // notifications (e.g. notifications/initialized) get no reply
      return err(id, -32601, `Method not found: ${m?.method}`);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const token = decodeURIComponent(new URL(req.url).pathname.split('/').filter(Boolean).pop() || '');
  if (!/^pfvc_[a-f0-9]{64}$/.test(token)) return reply({ error: 'Missing or wrong connector key in the URL.' }, 401);
  if (req.method === 'GET') return new Response('Method not allowed', { status: 405, headers: { ...cors, Allow: 'POST' } });
  if (req.method !== 'POST') return reply(err(null, -32600, 'POST only'), 405);
  let body: unknown;
  try { body = await req.json(); } catch { return reply(err(null, -32700, 'Parse error'), 400); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((x) => handle(token, x)))).filter(Boolean);
    return out.length ? reply(out) : new Response(null, { status: 202, headers: cors });
  }
  const out = await handle(token, body as { id?: unknown; method?: string });
  return out ? reply(out) : new Response(null, { status: 202, headers: cors });
});
