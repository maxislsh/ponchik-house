// Котик пишет в Telegram: читает общее состояние комнат из MQTT и шлёт напоминания.
// Запускается GitHub Actions раз в 10 минут. Токен бота лежит в секрете TG_TOKEN.
import mqtt from 'mqtt';

const TOKEN = process.env.TG_TOKEN;
const DRY = !TOKEN || process.env.DRY === '1';
const BROKER = process.env.BROKER || 'wss://broker.hivemq.com:8884/mqtt';
const ROOT = 'ponchikpet/v1/';
const URL = 'https://maxislsh.github.io/ponchik-house/pet/';
const H = 36e5, WIN = 50 * H, now = +process.env.NOW || Date.now();
const DECAY = { f: 100 / 14, m: 100 / 18, c: 100 / 40 };
const FOODS = { milk: [20, 5, '🥛'], fish: [40, 0, '🐟'], shrimp: [30, 12, '🍤'], chicken: [60, 5, '🍗'], cake: [25, 35, '🍰'], caviar: [70, 25, '🍣'] };
const EFFECT = { sick: () => ({ m: -15 }), med: () => ({ m: 5 }), train: () => ({ m: 15, f: -3 }), walk: () => ({ m: 25, f: -10 }), sleep: () => ({ m: 10 }), guest: () => ({ m: 20 }), feed: k => ({ f: (FOODS[k] || [30])[0], m: (FOODS[k] || [0, 0])[1] }), play: () => ({ m: 30, f: -5, c: -6 }), wash: () => ({ c: 75, m: -4 }), pet: () => ({ m: 8 }) };

const tg = async (method, body) => {
  if (DRY) { console.log('[dry]', method, JSON.stringify(body).slice(0, 300)); return { ok: true, result: [] }; }
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) console.log('tg error', method, j.description);
  return j;
};
const btn = (text = '🐱 Открыть котика') => ({ inline_keyboard: [[{ text, web_app: { url: URL } }]] });
const SITE = 'https://maxislsh.github.io/ponchik-house/';
const APPS = { pet: ['🐱 Котик', SITE + 'pet/'], adv: ['🎄 Календарь', SITE + 'advent/'], city: ['🏙️ Город', SITE + 'city/'], house: ['💌 Домик', SITE] };
const kb = keys => ({ inline_keyboard: keys.map(k => [{ text: APPS[k][0], web_app: { url: APPS[k][1] } }]) });
const send = (chat, text, b) => tg('sendMessage', { chat_id: chat, text, reply_markup: typeof b === 'object' && b ? b : btn(b) });

// ---- collect retained state
const client = mqtt.connect(BROKER, { clientId: 'ponchikbot' + Math.random().toString(36).slice(2, 8), clean: true, connectTimeout: 15000 });
const rooms = {}; let global = {};
await new Promise((res, rej) => { client.on('connect', res); client.on('error', rej); setTimeout(() => rej(new Error('mqtt timeout')), 20000); });
client.on('message', (topic, buf) => {
  if (!buf.length || !topic.startsWith(ROOT)) return;
  let o; try { o = JSON.parse(buf.toString()); } catch { return; }
  if (topic === ROOT + '_bot') { global = o; return; }
  const [code, who] = topic.slice(ROOT.length).split('/');
  if (!code || code === '_bot') return;
  const r = rooms[code] ||= { code, players: {}, bot: null };
  if (who === 'bot') r.bot = o; else if (who === '1' || who === '2') { o.p = +who; r.players[who] = o; }
});
client.subscribe([ROOT + '+/+', ROOT + '_bot'], { qos: 1 });
await new Promise(r => setTimeout(r, 6000));
// other games of the same couple: calendar, town, house (read-only)
{
  const extra = {};
  for (const r of Object.values(rooms)) {
    const lc = encodeURIComponent(decodeURIComponent(r.code).trim().toLowerCase()), raw = r.code;
    extra['ponchikadvent/v1/' + lc + '/'] = [r, 'adv']; extra['ponchikcity/v1/' + lc + '/'] = [r, 'city']; extra['ponchikhouse/v2/' + raw + '/'] = [r, 'house'];
  }
  client.on('message', (topic, buf) => {
    const i = topic.lastIndexOf('/'), base = topic.slice(0, i + 1), who = topic.slice(i + 1);
    const m = extra[base]; if (!m || !buf.length || (who !== '1' && who !== '2')) return;
    try { const o = JSON.parse(buf.toString()); (m[0][m[1]] ||= {})[who] = o; } catch { }
  });
  const subs = Object.keys(extra).map(b => b + '+');
  if (subs.length) { client.subscribe(subs, { qos: 0 }); await new Promise(r => setTimeout(r, 4000)); }
}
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
const VERB = { med: p => isM(p) ? 'дал лекарство' : 'дала лекарство', train: p => isM(p) ? 'позанимался с' : 'позанималась с', walk: p => isM(p) ? 'отпустил гулять' : 'отпустила гулять', feed: p => isM(p) ? 'покормил' : 'покормила', play: p => isM(p) ? 'поиграл с' : 'поиграла с', wash: p => isM(p) ? 'помыл' : 'помыла', pet: p => isM(p) ? 'погладил' : 'погладила', sleep: p => isM(p) ? 'уложил спать' : 'уложила спать', litter: p => isM(p) ? 'убрал лоток у' : 'убрала лоток у', guest: p => isM(p) ? 'позвал Ириску в гости к' : 'позвала Ириску в гости к' };
const ACC = { play: 'Пончиком', guest: 'Пончику', med: 'Пончику', train: 'Пончиком' };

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
    // wait until the other one has finished (no new actions for 4 minutes), then tell everything in one message
    if (evs.length && now - Math.max(...evs.map(e => e.ts)) < 4 * 60e3) continue;
    const maxTs = Math.max(B.seenEv[q] || 0, ...(o.ev || []).map(e => e.ts), first ? now : 0);
    const sendNew = o.send && o.send.k && o.send.ts > (B.seenSend[q] || (first ? now : 0));
    const noteNew = o.note && o.note.t && o.note.ts > (B.seenNote[q] || (first ? now : 0));
    if (other && other.tg && !online(other)) {
      const acts = [...new Set(evs.filter(e => e.a !== 'sick' && (e.a !== 'pet' || evs.length === 1)).map(e => e.a))];
      if (acts.length) {
        const food = evs.filter(e => e.a === 'feed').map(e => (FOODS[e.k] || [])[2]).filter(Boolean).slice(-1)[0] || '';
        const parts = acts.map(a => `${VERB[a] ? VERB[a](q) : a} ${ACC[a] || pname === 'Пончик' ? (ACC[a] || 'Пончика') : 'котика'}${a === 'feed' && food ? ' ' + food : ''}`);
        await send(other.tg, `${name(q)} ${parts.join(', ')} 💞`);
      }
      if (sendNew) { const k = { kiss: ['поцелуй', '💋'], hug: ['обнимашку', '🤗'], purr: ['мурчание', '🐾'] }[o.send.k] || ['привет', '💗']; await send(other.tg, `${k[1]} ${name(q)} передал${isM(q) ? '' : 'а'} тебе ${k[0]} через ${pname === 'Пончик' ? 'Пончика' : 'котика'}!`, 'Открыть и ответить'); }
      const hideNew = o.hide && o.hide.id && o.hide.ts > ((B.seenHide || {})[q] || (first ? now : 0)) && !(other.found || []).includes(o.hide.id);
      if (hideNew) await send(other.tg, `🎁 ${name(q)} спрятал${isM(q) ? '' : 'а'} для тебя секретик в комнате у ${pname === 'Пончик' ? 'Пончика' : 'котика'}. Найдёшь? ${pname} будет подсказывать «тепло» и «холодно».`, 'Искать секретик 🔍');
      if (noteNew) await send(other.tg, `✉️ ${pname} принёс записку от ${q === 1 ? 'Макса' : 'Ани'}. Открой, чтобы прочитать.`);
    }
    B.seenEv[q] = maxTs;
    if (o.hide && o.hide.ts) { B.seenHide = B.seenHide || {}; B.seenHide[q] = Math.max(B.seenHide[q] || 0, o.hide.ts); }
    if (o.send && o.send.ts) B.seenSend[q] = Math.max(B.seenSend[q] || 0, o.send.ts);
    if (o.note && o.note.ts) B.seenNote[q] = Math.max(B.seenNote[q] || 0, o.note.ts);
  }

  // reminders (at most 5 a day for each person, quiet 23:00–9:00 except bedtime)
  const today = dkey(now, tz), md = today.slice(5);
  const P = pname === 'Пончик', acc = P ? 'Пончика' : 'котика', dat = P ? 'Пончику' : 'котику';
  const sentToday = o => B.sent['n-' + o.p + '-' + today] || 0;
  const toOne = async (o, text, b) => { if (!o.tg || online(o) || sentToday(o) >= 5) return; B.sent['n-' + o.p + '-' + today] = sentToday(o) + 1; await send(o.tg, text, b); };
  const toAll2 = async (text, b) => { for (const o of chats) await toOne(o, text, b); };
  const visited = o => (o.days || []).includes(today);
  const awayH = last ? (now - last) / H : 0;
  const daysToNY = Math.round((Date.UTC(+today.slice(0, 4) + 1, 0, 1) - Date.parse(today + 'T00:00:00Z')) / 864e5);
  const season = md >= '12-01' || md <= '01-15';
  const allEv = ps.flatMap(o => (o.ev || []).map(e => ({ ...e, p: o.p }))).filter(e => e.ts > now - 50 * H).sort((a, b) => a.ts - b.ts);
  const sk = allEv.filter(e => e.a === 'sick').slice(-1)[0], meds = sk ? allEv.filter(e => e.a === 'med' && e.ts > sk.ts) : [];
  const medBy = new Set(meds.map(e => e.p)), sick = !!sk && !(medBy.size >= 2 || meds.length >= 3) && now - sk.ts < 48 * H;
  const pot = ps.map(o => o.pot).filter(x => x && x.id).sort((a, b) => b.ts - a.ts)[0]; let potNeeds = false;
  if (pot && !ps.some(o => (o.harv || []).includes(pot.id))) {
    const wd = [...new Set(ps.flatMap(o => (o.water || []).filter(w => w.id === pot.id).map(w => w.d)))].sort();
    const need = { catnip: 4, berry: 5, sun: 6 }[pot.seed] || 5, lastD = wd.length ? wd[wd.length - 1] : null;
    const gap = lastD ? Math.round((Date.parse(today) - Date.parse(lastD)) / 864e5) : 1;
    if (wd.length >= need) { if (hr >= 10 && hr < 22 && due('harv-' + pot.id, 24 * H)) { mark('harv-' + pot.id); await toAll2('🌱 На подоконнике созрел урожай! Соберите его.', 'Собрать урожай'); } }
    if (wd.length < need && !wd.includes(today) && gap < 3) potNeeds = true;
    if (wd.length < need && !wd.includes(today) && gap < 3 && hr >= 18 && hr < 23 && due('pot-' + today, 20 * H)) { mark('pot-' + today); await toAll2(gap >= 2 ? '🥀 Росток на подоконнике сохнет! Полейте сегодня, иначе он завянет.' : '🪴 Огородик сегодня ещё не полит. Кто польёт?', 'Полить 💧'); }
  }
  if (!quiet) {
    if (sick) for (const o of chats) if (!medBy.has(o.p) && due('sick-' + o.p + '-' + sk.ts, 4 * H)) { mark('sick-' + o.p + '-' + sk.ts); await toOne(o, `🤧 ${pname} простыл! Ему нужно лекарство от тебя${medBy.size ? `: ${name(3 - o.p)} уже ${isM(3 - o.p) ? 'дал' : 'дала'} свою дозу` : ''}.`, 'Дать лекарство 💊'); }
    if (s.f < 10 && due('starving', 4 * H)) { mark('starving'); mark('hungry'); await toAll2(`😿😿 ${pname} очень голодный и грустно смотрит на пустую миску. Покормите его скорее!`, 'Покормить 🍽️'); }
    else if (s.f < 30 && due('hungry', 5 * H)) { mark('hungry'); await toAll2(`😿 ${pname} проголодался. Покормите его, пожалуйста!`, 'Покормить 🍽️'); }
    else if (litter >= 80 && due('litter', 8 * H)) { mark('litter'); await toAll2(`🙀 У ${acc} грязный лоток. Уберёте?`); }
    else if (s.m < 20 && due('bored', 10 * H)) { mark('bored'); await toAll2(`🧶 ${pname} скучает и хочет поиграть.`, 'Поиграть 🎮'); }
    if (awayH > 48 && due('miss48', 20 * H)) { mark('miss48'); mark('miss'); await toAll2(`🥺 ${pname} совсем загрустил: вас нет уже ${Math.floor(awayH / 24)} ${Math.floor(awayH / 24) < 5 ? 'дня' : 'дней'}. Он спит у двери и ждёт вас.`, 'Вернуться к котику'); }
    else if (awayH > 20 && due('miss', 20 * H)) { mark('miss'); await toAll2(`😿 ${pname} скучает: к нему никто не заходил ${Math.round(awayH)} ч. Он сидит у окна и ждёт.`, 'Зайти к котику'); }
    // evening nudge: one of you was here today, the other not yet
    if (hr >= 19 && hr < 22 && due('nudge-' + today, 20 * H)) {
      const [a, b] = [r.players[1], r.players[2]];
      if (a && b) {
        const va = visited(a), vb = visited(b);
        if (va !== vb) { mark('nudge-' + today); const was = va ? a : b, not = va ? b : a; await toOne(not, `🐾 ${name(was.p)} уже ${was.p === 2 ? 'заходила' : 'заходил'} к ${dat} сегодня, а ты ещё нет. ${pname} ждёт!`); }
        else if (!va && !vb) { mark('nudge-' + today); await toAll2(`🐾 Сегодня к ${dat} ещё никто не заходил. Загляните хоть на минутку!`); }
      }
    }
    // one morning message about all the games, and one evening "still to do"
    const todo = o => {
      const out = [], keys = [];
      const a = r.adv && r.adv[o.p], dd = +today.slice(8);
      if (a && today.slice(0, 7) === '2026-12' && !(a.done || {})[dd]) { out.push(`🎄 окошко №${dd} в адвент-календаре`); keys.push('adv'); }
      const c = r.city && r.city[o.p];
      if (c) {
        const all = {}, hvAll = {}, prod = new Set(['sawmill', 'brickyard', 'greenhouse', 'teahouse']);
        for (const p of [1, 2]) { const x = r.city[p] || {}; for (const [id, it] of Object.entries(x.items || {})) if (it && (!all[id] || (it.ts || 0) > (all[id].ts || 0))) all[id] = it; for (const [id, t] of Object.entries(x.hv || {})) hvAll[id] = Math.max(hvAll[id] || 0, t || 0); }
        const ready = Object.entries(all).filter(([id, it]) => !it.del && prod.has(it.k) && now - (hvAll[id] || 0) > 8 * H).length;
        const parts = [];
        if (!(c.claims || {})[today]) parts.push('посылка дня');
        if (ready) parts.push(`урожай с ${ready} ${ready === 1 ? 'постройки' : 'построек'}`);
        if (parts.length) { out.push('🏙️ в городе ' + parts.join(' и ')); keys.push('city'); }
      }
      const hs = r.house || {}, h = hs[o.p];
      if (h && [1, 2].some(p => ((hs[p] || {}).s || []).includes(4)) && !(h.q || {})[today]) { out.push('💌 вопрос дня в Домике'); keys.push('house'); }
      return { out, keys };
    };
    if (hr >= 9 && hr < 12) for (const o of chats) if (due('dg-' + o.p + '-' + today, 20 * H)) {
      const t = todo(o), cat = [];
      if (s.f < 30) cat.push('проголодался'); if (s.m < 25) cat.push('скучает'); if (s.c < 25) cat.push('чумазый'); if (litter >= 60) cat.push('ждёт, когда уберут лоток');
      if (potNeeds) cat.push('просит полить огородик');
      let msg = `☀️ Доброе утро, ${name(o.p)}! Вот что ждёт сегодня:\n\n🐱 ${pname} ${cat.length ? cat.join(', ') : 'в порядке и ждёт тебя'}${season ? ', а в комнате выпали свежие снежинки ❄️' : ''}`;
      if (t.out.length) msg += '\n' + t.out.join('\n');
      if (md >= '12-01' && md <= '12-30') msg += `\n\n🎄 До Нового года ${daysToNY} ${daysToNY % 10 === 1 && daysToNY !== 11 ? 'день' : daysToNY % 10 >= 2 && daysToNY % 10 <= 4 && (daysToNY < 12 || daysToNY > 14) ? 'дня' : 'дней'}!`;
      mark('dg-' + o.p + '-' + today);
      await toOne(o, msg, kb(['pet', ...t.keys]));
    }
    if (hr >= 20 && hr < 22) for (const o of chats) if (due('ev-' + o.p + '-' + today, 20 * H)) {
      const t = todo(o); if (!t.out.length) continue;
      mark('ev-' + o.p + '-' + today);
      await toOne(o, `🌙 Сегодня ещё не сделано:\n${t.out.join('\n')}\n\nПончик напоминает, пока день не закончился 🐾`, kb(t.keys));
    }
    // letter under the tree
    if (md >= '12-26' && md <= '12-30' && hr >= 18) for (const o of chats) if (!(o.nyl && o.nyl.t) && due('nyl-' + o.p + '-' + today, 20 * H)) { mark('nyl-' + o.p + '-' + today); await toOne(o, `🎄 Ты ещё не ${o.p === 2 ? 'спрятала' : 'спрятал'} новогоднее письмо под ёлку для ${o.p === 1 ? 'Ани' : 'Макса'}. Оно откроется 31 декабря. Меню → «Новогоднее письмо».`); }
  }
  const wk = ev.filter(e => e.a === 'walk').slice(-1)[0];
  if (wk && now - wk.ts >= 2 * H && now - wk.ts < 6 * H && due('walk-' + wk.ts, 7 * 24 * H)) { mark('walk-' + wk.ts); await toAll2(`📮 ${pname} вернулся с прогулки и принёс открытку!`, 'Открыть открытку 📮'); }
  if (hr === 22 && !asleep && due('bed-' + today, 20 * H)) { mark('bed-' + today); await toAll2(`🌙 Уже 22:00. Пора укладывать ${acc} спать.`); }
  // our dates
  {
    const [Y, M, D] = today.split('-').map(Number), yrs = Y - 2026, mo = (Y - 2026) * 12 + M - 7;
    const bornT = Math.min(...ps.map(o => o.born || Infinity)), bd = isFinite(bornT) ? new Date(bornT + tz * 6e4) : null;
    const bm = bd ? (Y - bd.getUTCFullYear()) * 12 + M - 1 - bd.getUTCMonth() : 0;
    let pt = null;
    if (md === '07-22' && yrs > 0) pt = `💞 Сегодня ${yrs} ${yrs === 1 ? 'год' : yrs < 5 ? 'года' : 'лет'}, как вы познакомились в Progress Web! ${pname} устроил праздник, загляните.`;
    else if (md === '12-05' && yrs > 0) pt = `💋 Сегодня день вашего первого поцелуя! ${pname} приготовил праздник.`;
    else if (D === 22 && mo > 0) pt = `🎉 Сегодня ${mo} ${mo % 10 === 1 && mo % 100 !== 11 ? 'месяц' : [2, 3, 4].includes(mo % 10) && ![12, 13, 14].includes(mo % 100) ? 'месяца' : 'месяцев'}, как вы познакомились! ${pname} надул шарики и ждёт вас с тортиком.`;
    else if (bd && bm > 0 && D === bd.getUTCDate()) pt = `🎂 Сегодня ${pname} живёт с вами уже ${bm} ${bm % 10 === 1 && bm % 100 !== 11 ? 'месяц' : [2, 3, 4].includes(bm % 10) && ![12, 13, 14].includes(bm % 100) ? 'месяца' : 'месяцев'}! У него праздник.`;
    if (pt && hr >= 10 && hr < 22 && due('party-' + today, 20 * H)) { mark('party-' + today); for (const o of chats) await send(o.tg, pt, 'На праздник 🎈'); }
  }
  // weekly summary: Sunday evening
  if (new Date(Date.parse(today + 'T12:00:00Z')).getUTCDay() === 0 && hr >= 19 && hr < 22 && due('week-' + today, 5 * 24 * H)) {
    mark('week-' + today);
    const snap = B.wsnap || null, K = [['feed', '🍽️'], ['play', '🎮'], ['pet', '💗'], ['wash', '🫧'], ['train', '🎓'], ['walk', '🚶']];
    const lines = [1, 2].filter(p => r.players[p]).map(p => { const c = r.players[p].cnt || {}, o = (snap && snap[p]) || {}; return `${name(p)}: ` + K.map(([k, e]) => `${e} ${Math.max(0, (c[k] || 0) - (snap ? (o[k] || 0) : 0))}`).join(' · '); });
    const alb = ps.flatMap(o => o.album || []).filter(m => m.ts > now - 7 * 24 * H).sort((a, b) => b.ts - a.ts);
    const dream = ps.flatMap(o => o.dreams || []).some(d => d.ts > now - 7 * 24 * H);
    const snowW = ps.reduce((a, o) => a + ((o.cnt || {}).snow || 0) - (snap && snap[o.p] ? (snap[o.p].snow || 0) : 0), 0);
    let msg = `📊 Неделя ${pname === 'Пончик' ? 'Пончика' : 'котика'}${snap ? '' : ' (за всё время)'}\n\n${lines.join('\n')}`;
    if (snowW > 0) msg += `\n❄️ Снежинок поймали: ${snowW}`;
    if (alb.length) msg += `\n\n📸 Моменты недели: ${alb.slice(0, 3).map(m => (m.e || '') + ' ' + m.t).join(', ')}`;
    msg += dream ? '\n💭 Мечту недели исполнили ✅' : '\n💭 Мечту этой недели не успели, завтра будет новая';
    msg += `\n\nСпасибо, что заботитесь обо мне! Ваш ${pname} 🐾`;
    B.wsnap = {}; for (const o of ps) B.wsnap[o.p] = Object.assign({}, o.cnt || {});
    for (const o of chats) await send(o.tg, msg, 'Открыть котика');
  }
  if (md === '12-31' && hr >= 12 && due('ny-' + today, 20 * H)) { mark('ny-' + today); await toAll2('🎄 Под ёлкой у Пончика появились подарки и письмо для тебя!', 'Открыть подарок 🎁'); }
  for (const k in B.sent) if (now - B.sent[k] > 7 * 24 * H) delete B.sent[k];
  if (!DRY) await pub(ROOT + r.code + '/bot', B);
  console.log('room', r.code.slice(0, 3) + '…', 'players', ps.length, 'f', Math.round(s.f), 'litter', Math.round(litter));
}
client.end(true);
process.exit(0);
