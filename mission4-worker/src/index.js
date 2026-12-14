/**
 * ภารกิจ 4 · สถานะสด — Cloudflare Worker + Durable Object (SQLite)
 * - ทุกคนอ่านได้: GET /state  หรือเชื่อม WebSocket ที่ /ws
 * - เขียนได้เฉพาะผู้มี PIN (secret ชื่อ PIN): ผ่าน WebSocket {t:'op'} หรือ POST /op
 * - การเปลี่ยนแปลงถูกกระจายให้ทุกเครื่องทันทีเป็น {t:'op', rev, op} (ข้อความเล็ก) ทุกเครื่องใช้ reducer ตัวเดียวกัน
 */
import { DurableObject } from 'cloudflare:workers';

// ล้างข้อมูลอัตโนมัติเมื่อเริ่มวันงาน 16 ธ.ค. 2569 เวลา 00.00 น. (เวลาไทย) — ทำครั้งเดียว
const AUTO_RESET_AT = Date.UTC(2026, 11, 15, 17, 0, 0);
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS } });

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const url = new URL(req.url);
    if (url.pathname === '/' ) return json({ ok: true, app: 'mission4-live', paths: ['/state', '/ws', '/op', '/log'] });
    const stub = env.ROOM.get(env.ROOM.idFromName('mission4'));
    return stub.fetch(req);
  }
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.S = null; this.rev = 0; this.fails = 0; this.lockUntil = 0;
    ctx.blockConcurrencyWhile(async () => {
      this.S = (await ctx.storage.get('state')) || m4Blank();
      this.rev = (await ctx.storage.get('rev')) || 1;
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS oplog(rev INTEGER PRIMARY KEY, at INTEGER, op TEXT)');
      this.resetAt = Number(env.RESET_AT) || AUTO_RESET_AT;
      this.autoDone = await ctx.storage.get('autoReset');
      if (!this.autoDone) {
        if (Date.now() >= this.resetAt) await this.autoReset();
        else if ((await ctx.storage.getAlarm()) !== this.resetAt) await ctx.storage.setAlarm(this.resetAt);
      }
    });
  }
  async autoReset() {
    if (this.autoDone) return;
    await this.apply({ op: 'reset', set: '', id: 'autoreset', tm: 0, log: 'ล้างข้อมูลอัตโนมัติ — เริ่มวันงาน 16 ธ.ค. 2569' });
    this.autoDone = Date.now();
    await this.ctx.storage.put('autoReset', this.autoDone);
  }
  async alarm() { await this.autoReset(); }
  viewers() { return this.ctx.getWebSockets().length; }
  checkPin(pin) {
    const now = Date.now();
    if (now < this.lockUntil) return 'locked';
    if (!this.env.PIN) return 'nopin';
    if (String(pin || '') !== String(this.env.PIN)) {
      if (++this.fails >= 10) { this.lockUntil = now + 10 * 60 * 1000; this.fails = 0; }
      return 'pin';
    }
    this.fails = 0; return null;
  }
  async apply(op) {
    if (!op || typeof op !== 'object') throw new Error('bad op');
    op = JSON.parse(JSON.stringify(op));
    op.at = Date.now();
    const S = JSON.parse(JSON.stringify(this.S));
    m4Reduce(S, op);
    this.S = S; this.rev += 1;
    await this.ctx.storage.put({ state: S, rev: this.rev });
    try { this.ctx.storage.sql.exec('INSERT OR REPLACE INTO oplog(rev, at, op) VALUES (?, ?, ?)', this.rev, op.at, JSON.stringify(op)); } catch (e) {}
    const msg = JSON.stringify({ t: 'op', rev: this.rev, op, n: this.viewers() });
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(msg); } catch (e) {} }
    return this.rev;
  }
  async fetch(req) {
    if (!this.autoDone && Date.now() >= this.resetAt) await this.autoReset();
    const url = new URL(req.url);
    if (url.pathname === '/ws') {
      if (req.headers.get('Upgrade') !== 'websocket') return json({ ok: false, err: 'need websocket' }, 426);
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ t: 'state', rev: this.rev, state: this.S, n: this.viewers() }));
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/state') {
      if (url.searchParams.get('info') === '1') return json({ ok: true, autoResetAt: new Date(this.resetAt).toISOString(), autoResetDone: this.autoDone ? new Date(this.autoDone).toISOString() : null, alarm: await this.ctx.storage.getAlarm() });
      if (url.searchParams.get('since') === String(this.rev)) return json({ ok: true, same: true, rev: String(this.rev), n: this.viewers() });
      return json({ ok: true, rev: String(this.rev), state: this.S, n: this.viewers() });
    }
    if (url.pathname === '/log') {
      // บันทึกทุกคำสั่งตั้งแต่เริ่ม (ไม่ถูกตัด) — ใช้ทำรายงาน
      const rows = this.ctx.storage.sql.exec('SELECT rev, at, op FROM oplog ORDER BY rev').toArray();
      return json({ ok: true, rev: String(this.rev), ops: rows.map(r => ({ rev: r.rev, at: r.at, op: JSON.parse(r.op) })) });
    }
    if (url.pathname === '/op' && req.method === 'POST') {
      let b; try { b = await req.json(); } catch (e) { return json({ ok: false, err: 'bad json' }); }
      const e = this.checkPin(b.pin); if (e) return json({ ok: false, err: e });
      if (b.op && b.op.op === 'login') return json({ ok: true, rev: String(this.rev), state: this.S });
      try { const r = await this.apply(b.op); return json({ ok: true, rev: String(r), state: this.S }); }
      catch (x) { return json({ ok: false, err: String(x.message || x) }); }
    }
    return json({ ok: false, err: 'not found' }, 404);
  }
  async webSocketMessage(ws, data) {
    if (!this.autoDone && Date.now() >= this.resetAt) await this.autoReset();
    let m; try { m = JSON.parse(data); } catch (e) { return; }
    const reply = o => { try { ws.send(JSON.stringify({ ...o, rid: m.rid })); } catch (e) {} };
    if (m.t === 'ping') return reply({ t: 'pong', rev: this.rev, n: this.viewers() });
    if (m.t === 'sync') return reply({ t: 'state', rev: this.rev, state: this.S, n: this.viewers() });
    if (m.t === 'login' || m.t === 'op') {
      const e = this.checkPin(m.pin); if (e) return reply({ t: 'ack', ok: false, err: e });
      if (m.t === 'login') return reply({ t: 'ack', ok: true, rev: this.rev });
      try { const r = await this.apply(m.op); reply({ t: 'ack', ok: true, rev: r }); }
      catch (x) { reply({ t: 'ack', ok: false, err: String(x.message || x) }); }
    }
  }
  async webSocketClose(ws, code) { try { ws.close(code, 'bye'); } catch (e) {} }
  async webSocketError() {}
}

/* ===== M4 shared reducer — ใช้ร่วมกันทั้งหน้าเว็บ, Apps Script และ Cloudflare Worker (แก้ให้ตรงกันทุกที่) =====
   ผลลัพธ์ต้องขึ้นกับ op เท่านั้น (ไม่อ่านนาฬิกาเอง) เพื่อให้ทุกเครื่องคำนวณได้เหมือนกัน */
function m4Blank(){return {v:2,rounds:[],absent:{},subs:{},duty:{},extra:[],log:[],absT:{}}}
function m4Reduce(S,op){
  var okSet=function(x){return typeof x==='string'&&/^4\.\d{1,2}$/.test(x)};
  var okP=function(x){return (typeof x==='number'&&x>=0&&x<1000)||(typeof x==='string'&&/^x:[a-z0-9]{4,20}$/.test(x))};
  var str=function(x,n){return String(x==null?'':x).slice(0,n)};
  var num=function(x){x=Number(x);return isFinite(x)?x:0};
  var until=function(u){return u==null||u===''?null:num(u)};
  if(!op||typeof op.op!=='string')throw new Error('bad op');
  var sid=op.set, t=op.op, at=num(op.at);
  if(t!=='reset'&&t!=='dutyresetall'&&!okSet(sid))throw new Error('bad set');
  var arr=function(k){return (S[k][sid]=(S[k][sid]||[]).slice())};
  if(t==='plus'){
    var ppl=(op.ppl||[]).filter(okP).slice(0,30);
    if(S.rounds.some(function(r){return r.id===op.id}))return S;
    S.rounds.push({id:str(op.id,30),set:sid,tm:num(op.tm),at:at,ppl:ppl,n:ppl.length});
  } else if(t==='undo'){
    S.rounds=S.rounds.filter(function(r){return !(r.id===op.rid&&r.set===sid)});
  } else if(t==='abs'){
    if(!okP(op.pid))throw new Error('bad pid');
    var a=arr('absent'),k=a.indexOf(op.pid); if(k<0)a.push(op.pid); else a.splice(k,1);
    // ช่วงเวลาที่ขาด [เริ่ม, กลับมา|null]
    S.absT=S.absT||{}; var key=sid+'|'+op.pid, per=(S.absT[key]||[]).map(function(x){return x.slice()});
    if(k<0)per.push([num(op.tm),null]); else if(per.length&&per[per.length-1][1]==null)per[per.length-1][1]=num(op.tm);
    S.absT[key]=per;
  } else if(t==='sub'){
    if(!okP(op.pid))throw new Error('bad pid');
    if(typeof op.pid==='string'&&!S.extra.some(function(x){return x.id===op.pid}))S.extra.push({id:op.pid,n:str(op.n,60)});
    var s=arr('subs'); if(s.indexOf(op.pid)<0)s.push(op.pid);
  } else if(t==='unsub'){
    S.subs[sid]=(S.subs[sid]||[]).filter(function(x){return x!==op.pid});
  } else if(t==='duty'){
    S.duty[sid]={v:!!op.v,at:num(op.tm),until:until(op.until)};
  } else if(t==='swap'){
    if(!okSet(op.set2)||op.set2===sid)throw new Error('bad set2');
    S.duty[sid]={v:false,at:num(op.tm),until:until(op.until)};
    S.duty[op.set2]={v:true,at:num(op.tm),until:until(op.until)};
  } else if(t==='dutyreset'){
    delete S.duty[sid];
  } else if(t==='dutyresetall'){
    S.duty={};
  } else if(t==='reset'){
    var b=m4Blank(); for(var key in b)S[key]=b[key];
  } else throw new Error('unknown op');
  if(op.log){S.log.unshift({id:str(op.id,30)+'L',at:at,tm:num(op.tm),t:str(op.log,160)});S.log=S.log.slice(0,300)}
  return S;
}
