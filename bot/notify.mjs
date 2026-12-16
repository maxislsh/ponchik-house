// Котик пишет в Telegram: читает общее состояние комнат из MQTT и шлёт напоминания.
// Запускается GitHub Actions раз в 10 минут. Токен бота лежит в секрете TG_TOKEN.
import mqtt from 'mqtt';

const TOKEN = process.env.TG_TOKEN;
const DRY = !TOKEN || process.env.DRY === '1';
const BROKER = process.env.BROKER || 'wss://broker.hivemq.com:8884/mqtt';
const ROOT = 'ponchikpet/v1/';
const URL = 'https://maxislsh.github.io/ponchik-house/pet/';
const H = 36e5, WIN = 50 * H, now = Date.now();
const DECAY = { f: 100 / 14, m: 100 / 18, c: 100 / 40 };
const FOODS = { milk: [20, 5, '🥛'], fish: [40, 0, '🐟'], shrimp: [30, 12, '🍤'], chicken: [60, 5, '🍗'], cake: [25, 35, '🍰'], caviar: [70, 25, '🍣'] };
const EFFECT = { walk: () => ({ m: 25, f: -10 }), sleep: () => ({ m: 10 }), guest: () => ({ m: 20 }), feed: k => ({ f: (FOODS[k] || [30])[0], m: (FOODS[k] || [0, 0])[1] }), play: () => ({ m: 30, f: -5, c: -6 }), wash: () => ({ c: 75, m: -4 }), pet: () => ({ m: 8 }) };

const tg = async (method, body) => {
  if (DRY) { console.log('[dry]', method, JSON.stringify(body).slice(0, 300)); return { ok: true, result: [] }; }
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) console.log('tg error', method, j.description);
  return j;
};
const btn = (text = '🐱 Открыть котика') => ({ inline_keyboard: [[{ text, web_app: { url: URL } }]] });
const send = (chat, text, b) => tg('sendMessage', { chat_id: chat, text, reply_markup: btn(b) });

// ---- collect retained state
const client = mqtt.connect(BROKER, { clientId: 'ponchikbot' + Math.random().toString(36).slice(2, 8), clean: true, connectTimeout: 15000 });
const rooms = {}; let global = {};
await new Promise((res, rej) => { client.on('connect', res); client.on('error', rej); setTimeout(() => rej(new Error('mqtt timeout')), 20000); });
client.on('message', (topic, buf) => {
  if (!buf.length) return;
  let o; try { o = JSON.parse(buf.toString()); } catch { return; }
  if (topic === ROOT + '_bot') { global = o; return; }
  const [code, who] = topic.slice(ROOT.length).split('/');
  if (!code || code === '_bot') return;
  const r = rooms[code] ||= { code, players: {}, bot: null };
  if (who === 'bot') r.bot = o; else if (who === '1' || who === '2') { o.p = +who; r.players[who] = o; }
});
client.subscribe([ROOT + '+/+', ROOT + '_bot'], { qos: 1 });
await new Promise(r => setTimeout(r, 6000));
const pub = (t, o) => new Promise(r => client.publish(t, JSON.stringify(o), { qos: 1, retain: true }, r));

// ---- /start and other messages to the bot
{
  const up = await tg('getUpdates', { offset: (global.offset || 0) + 1, timeout: 0, allowed_updates: ['message'] });
  for (const u of up.result || []) {
    global.offset = Math.max(global.offset || 0, u.update_id);
    const m = u.message; if (!m || !m.chat) continue;
    await send(m.chat.id, 'Мяу! Я Пончик, ваш общий котик 🐱\n\nОткрой меня кнопкой ниже, выбери себя и введи код вашей комнаты. Я буду писать, когда проголодаюсь, когда пора спать и что для меня сделал второй хозяин.');
  }
  if (!DRY) await pub(ROOT + '_bot', global);
}

// ---- per room
const dkey = (t, tz) => { const d = new Date(t + tz * 6e4); return d.toISOString().slice(0, 10); };
const hourOf = (t, tz) => new Date(t + tz * 6e4).getUTCHours();
const isM = p => p !== 2;
const VERB = { walk: p => isM(p) ? 'отпустил гулять' : 'отпустила гулять', feed: p => isM(p) ? 'покормил' : 'покормила', play: p => isM(p) ? 'поиграл с' : 'поиграла с', wash: p => isM(p) ? 'помыл' : 'помыла', pet: p => isM(p) ? 'погладил' : 'погладила', sleep: p => isM(p) ? 'уложил спать' : 'уложила спать', litter: p => isM(p) ? 'убрал лоток у' : 'убрала лоток у', guest: p => isM(p) ? 'позвал Ириску в гости к' : 'позвала Ириску в гости к' };
const ACC = { play: 'Пончиком', guest: 'Пончику' };

for (const r of Object.values(rooms)) {
  const ps = Object.values(r.players); if (!ps.length) continue;
  const chats = ps.filter(o => o.tg); if (!chats.length) continue;
  const B = r.bot || { sent: {}, seenEv: {}, seenSend: {}, seenNote: {} };
  const first = !r.bot;
  const tz = (ps.find(o => typeof o.tz === 'number') || { tz: 120 }).tz;
  const name = p => (r.players[p] && r.players[p].name) || (p === 1 ? 'Макс' : 'Аня');
  const pname = (ps.map(o => o.pname).filter(Boolean).sort((a, b) => (b.ts || 0) - (a.ts || 0))[0] || {}).v || 'Пончик';
  // world
  let ev = []; ps.forEach(o => (o.ev || []).forEach(e => ev.push({ ...e, p: o.p })));
  ev = ev.filter(e => e.ts > now - WIN && e.ts <= now + 6e4).sort((a, b) => a.ts - b.ts);
  const born = Math.min(...ps.map(o => o.born || Infinity));
  const b0 = isFinite(born) ? born : now;
  let s = { f: 0, m: 0, c: 0 }, t = now - WIN, fresh = b0 > now - WIN;
  const step = to => { const h = (to - t) / H; for (const k in s) s[k] = Math.max(0, s[k] - DECAY[k] * h); t = to; };
  const birth = () => { if (fresh && t >= b0 - 1) { s = { f: 60, m: 60, c: 90 }; fresh = false; } };
  for (const e of ev) { if (fresh && e.ts >= b0) { step(b0); birth(); } step(Math.max(t, e.ts)); const d = EFFECT[e.a] ? EFFECT[e.a](e.k) : {}; for (const k in d) s[k] = Math.min(100, Math.max(0, s[k] + d[k])); }
  if (fresh) { step(Math.max(t, Math.min(b0, now))); birth(); } step(now);
  const lastL = Math.max(b0, ...ev.filter(e => e.a === 'litter').map(e => e.ts));
  const litter = !isFinite(born) ? 0 : (born > now - WIN || ev.some(e => e.a === 'litter')) ? Math.min(100, (now - lastL) / H * 5) : 100;
  const last = Math.max(0, ...ev.map(e => e.ts));
  const hr = hourOf(now, tz), quiet = hr >= 23 || hr < 9;
  const sl = ev.filter(e => e.a === 'sleep').slice(-1)[0], asleep = !!(sl && now - sl.ts < 11 * H);
  const online = o => now - (o.seen || 0) < 3 * 60e3;
  const due = (k, cd) => now - (B.sent[k] || 0) > cd;
  const mark = k => { B.sent[k] = now; };
  const toAll = async (text, b) => { for (const o of chats) if (!online(o)) await send(o.tg, text, b); };

  // partner news (actions, kisses, notes)
  for (const o of ps) {
    const q = o.p, other = r.players[3 - q];
    const evs = (o.ev || []).filter(e => e.ts > (B.seenEv[q] || (first ? now : 0)));
    const maxTs = Math.max(B.seenEv[q] || 0, ...(o.ev || []).map(e => e.ts), first ? now : 0);
    const sendNew = o.send && o.send.k && o.send.ts > (B.seenSend[q] || (first ? now : 0));
    const noteNew = o.note && o.note.t && o.note.ts > (B.seenNote[q] || (first ? now : 0));
    if (other && other.tg && !online(other)) {
      const acts = [...new Set(evs.filter(e => e.a !== 'pet' || evs.length === 1).map(e => e.a))];
      if (acts.length) {
        const food = evs.filter(e => e.a === 'feed').map(e => (FOODS[e.k] || [])[2]).filter(Boolean).slice(-1)[0] || '';
        const parts = acts.map(a => `${VERB[a] ? VERB[a](q) : a} ${ACC[a] || pname === 'Пончик' ? (ACC[a] || 'Пончика') : 'котика'}${a === 'feed' && food ? ' ' + food : ''}`);
        await send(other.tg, `${name(q)} ${parts.join(', ')} 💞`);
      }
      if (sendNew) { const k = { kiss: ['поцелуй', '💋'], hug: ['обнимашку', '🤗'], purr: ['мурчание', '🐾'] }[o.send.k] || ['привет', '💗']; await send(other.tg, `${k[1]} ${name(q)} передал${isM(q) ? '' : 'а'} тебе ${k[0]} через ${pname === 'Пончик' ? 'Пончика' : 'котика'}!`, 'Открыть и ответить'); }
      if (noteNew) await send(other.tg, `✉️ ${pname} принёс записку от ${q === 1 ? 'Макса' : 'Ани'}. Открой, чтобы прочитать.`);
    }
    B.seenEv[q] = maxTs;
    if (o.send && o.send.ts) B.seenSend[q] = Math.max(B.seenSend[q] || 0, o.send.ts);
    if (o.note && o.note.ts) B.seenNote[q] = Math.max(B.seenNote[q] || 0, o.note.ts);
  }

  // reminders
  if (!quiet) {
    if (s.f < 25 && due('hungry', 6 * H)) { mark('hungry'); await toAll(`😿 ${pname} проголодался. Покормите его, пожалуйста!`); }
    else if (litter >= 80 && due('litter', 8 * H)) { mark('litter'); await toAll(`🙀 У ${pname === 'Пончик' ? 'Пончика' : 'котика'} грязный лоток. Уберёте?`); }
    else if (s.m < 20 && due('bored', 10 * H)) { mark('bored'); await toAll(`🧶 ${pname} скучает и хочет поиграть.`); }
    if (last && now - last > 20 * H && due('miss', 20 * H)) { mark('miss'); await toAll(`😿 ${pname} скучает: к нему никто не заходил ${Math.round((now - last) / H)} ч.`); }
  }
  const wk = ev.filter(e => e.a === 'walk').slice(-1)[0];
  if (wk && now - wk.ts >= 2 * H && now - wk.ts < 6 * H && due('walk-' + wk.ts, 7 * 24 * H)) { mark('walk-' + wk.ts); await toAll(`📮 ${pname} вернулся с прогулки и принёс открытку!`, 'Открыть открытку 📮'); }
  const today = dkey(now, tz);
  if (hr === 22 && !asleep && due('bed-' + today, 20 * H)) { mark('bed-' + today); await toAll(`🌙 Уже 22:00. Пора укладывать ${pname === 'Пончик' ? 'Пончика' : 'котика'} спать.`); }
  const md = today.slice(5);
  if (md === '12-31' && hr >= 12 && due('ny-' + today, 20 * H)) { mark('ny-' + today); await toAll('🎄 Под ёлкой у Пончика появились подарки и письмо для тебя!', 'Открыть подарок 🎁'); }
  for (const k in B.sent) if (now - B.sent[k] > 7 * 24 * H) delete B.sent[k];
  if (!DRY) await pub(ROOT + r.code + '/bot', B);
  console.log('room', r.code.slice(0, 3) + '…', 'players', ps.length, 'f', Math.round(s.f), 'litter', Math.round(litter));
}
client.end(true);
process.exit(0);
