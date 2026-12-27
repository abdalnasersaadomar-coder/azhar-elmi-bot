import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  Browsers,
  getAggregateVotesInPollMessage
} from '@whiskeysockets/baileys';
import pino from 'pino';
import fs from 'fs';
import { CONFIG, EXAMS, CURRICULUM, DUAS, AZKAR, BAD_WORDS } from './config.js';
import {
  groupsDB, scoresDB, customQuestionsDB, saveG, saveS, saveCustomQ,
  getGroup, getScore, getRank, diffPoints, awardPoints, resetAllScores
} from './db.js';

// ================= تحميل بنك الأسئلة (questions.json + custom_questions.json) =================
const ALL_QUESTIONS = [];
const QUESTIONS_BY_SUBJECT = {};

const registerQuestion = (q) => {
  if (!q?.q || !Array.isArray(q?.opts) || q.opts.length < 2) return;
  ALL_QUESTIONS.push(q);
  if (!QUESTIONS_BY_SUBJECT[q.subject]) QUESTIONS_BY_SUBJECT[q.subject] = [];
  QUESTIONS_BY_SUBJECT[q.subject].push(q);
};

try {
  const arr = JSON.parse(fs.readFileSync(CONFIG.files.questions, 'utf8'));
  if (Array.isArray(arr)) arr.forEach(registerQuestion);
} catch (e) {
  console.error('❌ تعذر تحميل questions.json:', e.message);
}
if (Array.isArray(customQuestionsDB)) customQuestionsDB.forEach(registerQuestion);

// ================= ألوان وطباعة Termux =================
const C = { r: '\x1b[0m', b: '\x1b[1m', g: '\x1b[32m', y: '\x1b[33m', red: '\x1b[31m', c: '\x1b[36m' };
const banner = () => console.log(`${C.c}${C.b}
╔══════════════════════════════════════════╗
║   🧪 ${CONFIG.botName} v5.0.0  ║
║   📚 بنك الأسئلة: ${String(ALL_QUESTIONS.length).padEnd(4)} سؤال Poll جاهز   ║
║   📱 +${CONFIG.phoneNumber}                       ║
╚══════════════════════════════════════════╝${C.r}`);

const log = (m, lvl = 'INFO') => {
  const t = new Date().toLocaleString('ar-EG', { timeZone: CONFIG.timezone });
  const line = `[${t}] [${lvl}] ${m}`;
  console.log(`${lvl === 'ERROR' ? C.red : lvl === 'WARN' ? C.y : lvl === 'OK' ? C.g : C.c}${line}${C.r}`);
  try { fs.appendFileSync(CONFIG.files.log, line + '\n'); } catch {}
};

// ================= الوقت والتاريخ والامتحانات =================
const nowInfo = () => {
  const now = new Date();
  return {
    now,
    time: new Intl.DateTimeFormat('ar-EG', { timeZone: CONFIG.timezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }).format(now),
    greg: new Intl.DateTimeFormat('ar-EG', { timeZone: CONFIG.timezone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }).format(now),
    hijri: new Intl.DateTimeFormat('ar-EG-u-ca-islamic', { timeZone: CONFIG.timezone, year: 'numeric', month: 'long', day: 'numeric' }).format(now),
    ymd: new Intl.DateTimeFormat('en-CA', { timeZone: CONFIG.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now),
    h24: parseInt(new Intl.DateTimeFormat('en-GB', { timeZone: CONFIG.timezone, hour: '2-digit', hour12: false }).format(now), 10),
    min: parseInt(new Intl.DateTimeFormat('en-GB', { timeZone: CONFIG.timezone, minute: '2-digit' }).format(now), 10)
  };
};

const nextExam = () => {
  const { now } = nowInfo();
  for (const e of EXAMS) {
    const d = new Date(`${e.date}T${e.start}:00+02:00`);
    if (d > now) {
      const ms = d - now;
      return { ...e, days: Math.floor(ms / 86400000), hours: Math.floor((ms / 3600000) % 24), mins: Math.floor((ms / 60000) % 60) };
    }
  }
  return null;
};
const todayExam = () => EXAMS.find(e => e.date === nowInfo().ymd) || null;
const tmrExam = () => {
  const t = new Intl.DateTimeFormat('en-CA', { timeZone: CONFIG.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 86400000));
  return EXAMS.find(e => e.date === t) || null;
};
const buildReminderText = (h24 = 8) => {
  const td = todayExam(), tm = tmrExam(), nx = nextExam();
  return td && h24 === 8
    ? `🔔 *امتحان اليوم:* ${td.subject}\nبالتوفيق للجميع 🤲`
    : tm
      ? `🔔 *امتحان غدًا:* ${tm.day} ${tm.date}\n📚 ${tm.subject}`
      : nx
        ? `⏰ *تذكير مذاكرة:* أقرب امتحان *${nx.subject}*\n⏳ بعد *${nx.days} يوم و${nx.hours} ساعة*`
        : '';
};
const studyPlanText = () => {
  const nx = nextExam(), td = todayExam();
  if (td) return `🎯 *خطة اليوم (يوم امتحان!):*\n• راجع أهم قوانين ونقاط: *${td.subject}*\n• ابدأ بدعاء المذاكرة وتجنب السهر.`;
  if (!nx) return '✅ انتهت امتحانات الترم الأول! استمتع بالإجازة.';
  return `🗓️ *خطة مذاكرة سريعة:*\n⏳ أقرب امتحان: *${nx.subject}* (${nx.day} ${nx.date})\n• 25 دقيقة مراجعة مركّزة\n• 5 دقائق استراحة\n• 25 دقيقة حل أسئلة (اكتب *سؤال* أو *منافسة*)\n\n💡 ابدأ الآن بـ \`!مؤقت 25\``;
};

// ================= Cache للسرعة =================
const metaCache = new Map();
const getMetaFast = async (sock, gid) => {
  const cached = metaCache.get(gid);
  if (cached && Date.now() - cached.ts < CONFIG.cacheTtlMs) return cached.data;
  try {
    const data = await sock.groupMetadata(gid);
    metaCache.set(gid, { data, ts: Date.now() });
    return data;
  } catch { return cached?.data || null; }
};
const getAdmins = async (sock, gid, uid) => {
  const meta = await getMetaFast(sock, gid);
  if (!meta) return { isAdmin: false, isBotAdmin: false, meta: null };
  const bot = jidNormalizedUser(sock.user.id);
  const u = meta.participants.find(x => jidNormalizedUser(x.id) === jidNormalizedUser(uid));
  const b = meta.participants.find(x => jidNormalizedUser(x.id) === bot);
  return { isAdmin: ['admin', 'superadmin'].includes(u?.admin), isBotAdmin: ['admin', 'superadmin'].includes(b?.admin), meta };
};

// ================= المنيو =================
const mainMenu = () => {
  const n = nowInfo(), nx = nextExam();
  return `╔══════════════════════╗
║ 🧪 *${CONFIG.botName}* ║
║   📊 ${ALL_QUESTIONS.length} سؤال Poll v5.0  ║
╚══════════════════════╝
🗓️ ${n.greg}
⏰ ${n.time} (مصر)
${nx ? `⏳ أقرب امتحان: *${nx.days} يوم و${nx.hours} ساعة*` : '✅ انتهت امتحانات الترم الأول'}

*اكتب الرقم فقط:*
*1* ← 📚 المنهج والمواد
*2* ← 📅 الامتحانات والخطة واليومي
*3* ← ⏳ المؤقت والتركيز
*4* ← 📊 الأسئلة (Poll / منافسة / تحكم)
*5* ← 📝 الملخصات والمهام
*6* ← 🛡️ إدارة وحماية الجروب

⚡ *سريع (بدون !):*
*سؤال* • *منافسة* • *بروفايل* • *top* • *امتحان* • *خطة* • *دعاء*`;
};

const SECTIONS = {
  1: `📚 *المنهج (علمي):*\n• \`منهج\` — كل المواد\n• \`!منهج <مادة>\` (تفسير/توحيد/نحو/فقه/حديث/صرف/بلاغة/ادب/فيزياء/كيمياء/رياضة/انجليزي)`,
  2: `📅 *الامتحانات والأسئلة اليومية:*\n• \`امتحان\` • \`بكره\` • \`خطة\` • \`جدول\` • \`سؤال_اليوم\`\n• مشرف: \`!تذكير_امتحان on|off\` • \`!يومي on|off\` • \`!مادة_يومية <مادة|عام>\` • \`!تيست_تذكير\``,
  3: `⏳ *التركيز والمؤقت:*\n• \`!مؤقت 25\` • \`!استراحة 5\` • \`إلغاء_مؤقت\` • \`تركيزي\``,
  4: `📊 *الأسئلة والتحكم (${ALL_QUESTIONS.length} سؤال):*\n• \`سؤال\` (حسب وضع الجروب Poll أو نص)\n• \`منافسة\` (3 جولات مع إعلان البطل!)\n• \`تحدي\` (5 أسئلة سريعة) • \`سؤال_نص\` • \`احصائيات_البنك\`\n• باسم المادة: \`توحيد\` \`تفسير\` \`نحو\` \`فقه\` \`حديث\` \`صرف\` \`بلاغة\` \`ادب\` \`فيزياء\` \`كيمياء\` \`رياضة\` \`انجليزي\`\n• \`تلميح\` • \`اجابة\` • \`بروفايل\` • \`نقاطي\` • \`top\`\n\n*تحكم المشرف في الأسئلة:*\n• \`!وضع_الاسئلة poll|text\`\n• \`!وقت_السؤال 45\` (20–180 ثانية)\n• \`!قفل_الاسئلة on|off\`\n• \`!صعوبة سهل|متوسط|صعب|الكل\`\n• \`!اضف_سؤال مادة | سؤال | خ1 | خ2 | خ3 | خ4 | رقم_الصح | شرح\`\n• \`!تصفير_النقاط\``,
  5: `📝 *الملخصات والمهام:*\n• \`ملخصات\` • \`!ملخص <عنوان>\` • \`مهام\`\n• مشرف: \`!addnote عنوان | نص\` • \`!حذف_ملخص <عنوان>\`\n• \`!مهمة <نص>\` • \`!تم <رقم>\` • \`!حذف_مهمة <رقم>\``,
  6: `🛡️ *إدارة الجروب (مشرفين):*\n• \`!open\` • \`!close [30m]\` • \`!tagall [رسالة]\` • \`!hidetag <رسالة>\`\n• \`!rules\` / \`!setrules\` • \`!welcome on|off\` / \`!setwelcome\`\n• \`!warn\` (3/3 طرد) • \`!unwarn\` • \`!antilink on|off\` • \`!antibad on|off\`\n• \`!kick\` • \`!promote\` • \`!demote\` • \`!link\` • \`!revoke\` • \`!info\` • \`!ping\``
};

// ================= أدوات مساعدة =================
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const norm = (s = '') => s.toString().trim().toLowerCase()
  .replace(/[\u064B-\u065Fـ]/g, '')
  .replace(/[أإآ]/g, 'ا')
  .replace(/ة/g, 'ه')
  .replace(/ى/g, 'ي')
  .replace(/\s+/g, ' ');
const stripAl = (s = '') => norm(s).replace(/^ال/, '');
const isCorrectText = (input, answer) => {
  const u = norm(input), a = norm(answer);
  if (!u || !a) return false;
  return u === a || stripAl(u) === stripAl(a) || (a.length >= 4 && u.includes(a));
};
const txt = (m) => (m?.message?.conversation || m?.message?.extendedTextMessage?.text || m?.message?.imageMessage?.caption || m?.message?.videoMessage?.caption || '').trim();
const senderOf = (m) => jidNormalizedUser(m.key.participant || m.key.remoteJid);
const targetOf = (m) => { const c = m.message?.extendedTextMessage?.contextInfo; return c?.mentionedJid?.[0] ? jidNormalizedUser(c.mentionedJid[0]) : c?.participant ? jidNormalizedUser(c.participant) : null; };
const parseDur = (s = '') => { const m = s.match(/^(\d+)(s|m|h)$/i); return m ? +m[1] * (m[2].toLowerCase() === 's' ? 1000 : m[2].toLowerCase() === 'm' ? 60000 : 3600000) : null; };

const QUICK_CMDS = new Set([
  '1', '2', '3', '4', '5', '6',
  'menu', 'منيو', 'اوامر', 'أوامر', 'help', 'مساعده', 'مساعدة',
  'وقت', 'تاريخ', 'اليوم', 'دعاء', 'ذكر', 'ping', 'بنج',
  'منهج', 'مواد', 'جدول', 'جدول_الامتحانات', 'امتحان', 'بكره', 'بكرة', 'خطة', 'خطه',
  'سؤال', 'سؤال_اليوم', 'سؤال_نص', 'تحدي', 'منافسة', 'منافسه', 'احصائيات_البنك',
  'تفسير', 'توحيد', 'نحو', 'فقه', 'حديث', 'صرف', 'بلاغة', 'بلاغه', 'ادب', 'أدب', 'فيزياء', 'كيمياء', 'رياضة', 'رياضه', 'انجليزي',
  'تلميح', 'اجابة', 'إجابة', 'نقاطي', 'بروفايل', 'رتبتي', 'top', 'ترتيب', 'تركيزي', 'الغاء_مؤقت', 'إلغاء_مؤقت',
  'مهام', 'ملخصات', 'قوانين', 'rules'
]);
const QUIZ_MAP = {
  'سؤال': 'عام', 'تفسير': 'تفسير', 'توحيد': 'توحيد', 'نحو': 'نحو', 'فقه': 'فقه',
  'حديث': 'حديث', 'صرف': 'صرف', 'بلاغه': 'بلاغة', 'بلاغة': 'بلاغة', 'ادب': 'ادب',
  'فيزياء': 'فيزياء', 'كيمياء': 'كيمياء', 'رياضه': 'رياضة', 'رياضة': 'رياضة', 'انجليزي': 'انجليزي'
};
const ADMIN_PREFIX_CMDS = new Set([
  'open', 'close', 'kick', 'promote', 'demote', 'warn', 'unwarn', 'antilink', 'antibad',
  'setrules', 'welcome', 'setwelcome', 'addnote', 'حذف_ملخص', 'مهمه', 'مهمة', 'تم',
  'حذف_مهمة', 'حذف_مهمه', 'تذكير_امتحان', 'يومي', 'مادة_يومية', 'ماده_يوميه', 'تيست_تذكير',
  'وضع_الاسئلة', 'وضع_الاسئله', 'وقت_السؤال', 'قفل_الاسئلة', 'قفل_الاسئله', 'صعوبة', 'صعوبه',
  'اضف_سؤال', 'تصفير_النقاط', 'info', 'link', 'revoke', 'tagall', 'hidetag', 'منشن'
]);

const timers = new Map();
const textQuizzes = new Map();
const activePolls = new Map(); // msgId -> entry with winners[]
const battles = new Map();     // jid -> { scores: Map, roundsLeft }
const msgCache = new Map();
const sentRem = new Set();
let remLoop = null;
let reconnecting = false;

const cacheMsg = (m) => {
  if (!m?.key?.id || !m?.message) return;
  msgCache.set(m.key.id, m.message);
  if (msgCache.size > 500) msgCache.delete(msgCache.keys().next().value);
};

const pickQuestion = (subjectKey, diffFilter = 'الكل') => {
  if (!ALL_QUESTIONS.length) return null;
  let pool = subjectKey && subjectKey !== 'عام' ? (QUESTIONS_BY_SUBJECT[subjectKey] || ALL_QUESTIONS) : ALL_QUESTIONS;
  if (diffFilter && diffFilter !== 'الكل') {
    const filtered = pool.filter(q => q.diff === diffFilter);
    if (filtered.length) pool = filtered;
  }
  return pick(pool);
};

const getDailyQuestion = (ymd, subject = 'عام') => {
  const pool = subject && subject !== 'عام' && QUESTIONS_BY_SUBJECT[subject]?.length
    ? QUESTIONS_BY_SUBJECT[subject]
    : ALL_QUESTIONS;
  if (!pool.length) return null;
  let hash = 0;
  for (let i = 0; i < ymd.length; i++) hash = (hash * 31 + ymd.charCodeAt(i)) >>> 0;
  return pool[hash % pool.length];
};

// إرسال سؤال Poll مع تتبع الفائزين (الأول / الثاني / الثالث)
async function sendPollQuiz(sock, jid, label, qObj, opts = {}) {
  const { durationSec = CONFIG.pollDurationSec, silentTimer = false, battleRef = null } = opts;
  if (!qObj) {
    await sock.sendMessage(jid, { text: '⚠️ لا توجد أسئلة متاحة.' });
    return;
  }
  const correctText = qObj.opts[qObj.a];
  const pts = diffPoints(qObj.diff);
  const sent = await sock.sendMessage(jid, {
    poll: {
      name: `📊 [${label} • ${qObj.diff || 'متوسط'} • +${pts}ن] ${qObj.q}`,
      values: qObj.opts,
      selectableCount: 1
    }
  });
  cacheMsg(sent);
  const pid = sent?.key?.id;
  if (!pid) return;

  const entry = {
    jid,
    subject: qObj.subject,
    diff: qObj.diff || 'متوسط',
    pts,
    q: qObj,
    msg: sent,
    correctText,
    winners: [], // ordered array of { jid, pts }
    seenCorrect: new Set(),
    battleRef,
    timer: setTimeout(async () => {
      if (!activePolls.has(pid)) return;
      activePolls.delete(pid);
      const curT = textQuizzes.get(jid);
      if (curT?.pid === pid) textQuizzes.delete(jid);
      if (!silentTimer) {
        const winLines = entry.winners.length
          ? entry.winners.slice(0, 3).map((w, i) => `${['🥇', '🥈', '🥉'][i]} @${w.jid.split('@')[0]} (+${w.pts}ن)`).join('\n')
          : 'لم يصب أحد هذه المرة.';
        await sock.sendMessage(jid, {
          text: `⌛ *انتهى وقت السؤال!*\n✅ الإجابة الصحيحة: *${correctText}*\n💡 ${qObj.exp}\n\n🏆 *الفائزون:*\n${winLines}`,
          mentions: entry.winners.slice(0, 3).map(w => w.jid)
        });
      }
      if (battleRef) battleRef.onRoundDone?.();
    }, durationSec * 1000)
  };
  activePolls.set(pid, entry);
  textQuizzes.set(jid, { q: qObj.q, a: correctText, exp: qObj.exp, subject: qObj.subject, pts, pid, timer: entry.timer });
}

async function sendTextQuiz(sock, jid, qObj, durationSec = 45) {
  if (!qObj) return;
  const ans = qObj.opts[qObj.a];
  const pts = diffPoints(qObj.diff);
  const timer = setTimeout(async () => {
    if (textQuizzes.has(jid)) {
      textQuizzes.delete(jid);
      await sock.sendMessage(jid, { text: `⌛ *انتهى الوقت!*\n✅ الإجابة: *${ans}*\n💡 ${qObj.exp}` });
    }
  }, durationSec * 1000);
  textQuizzes.set(jid, { q: qObj.q, a: ans, exp: qObj.exp, subject: qObj.subject, pts, timer });
  await sock.sendMessage(jid, {
    text: `❓ *[${qObj.subject} • ${qObj.diff}]* ${qObj.q}\n• ${qObj.opts.join('\n• ')}\n\n⏳ ${durationSec} ثانية — اكتب الإجابة مباشرة (+${pts}ن)!`
  });
}

const startScheduler = (sock) => {
  if (remLoop) clearInterval(remLoop);
  remLoop = setInterval(async () => {
    try {
      const { ymd, h24, min } = nowInfo();
      if (min !== 0) return;

      if (CONFIG.reminderHours.includes(h24)) {
        for (const [gid, g] of Object.entries(groupsDB)) {
          if (!gid.endsWith('@g.us') || !g.examReminder) continue;
          const rk = `rem|${gid}|${ymd}|${h24}`;
          if (sentRem.has(rk)) continue;
          sentRem.add(rk);
          const msg = buildReminderText(h24);
          if (msg) await sock.sendMessage(gid, { text: msg });
        }
      }

      if (CONFIG.dailyQuizHours.includes(h24)) {
        for (const [gid, g] of Object.entries(groupsDB)) {
          if (!gid.endsWith('@g.us') || !g.dailyQuiz) continue;
          const dk = `dq|${gid}|${ymd}|${h24}`;
          if (sentRem.has(dk)) continue;
          sentRem.add(dk);
          const q = pickQuestion(g.dailySubject || 'عام', g.quizDiff || 'الكل');
          if (q) await sendPollQuiz(sock, gid, `سؤال يومي • ${q.subject}`, q, { durationSec: g.quizTimerSec || 45 });
        }
      }
    } catch {}
  }, 30000);
};

// ================= الاتصال =================
async function start(mode = 'run') {
  fs.mkdirSync(CONFIG.authDir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(CONFIG.authDir);
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    getMessage: async (key) => msgCache.get(key.id) || undefined
  });
  sock.ev.on('creds.update', saveCreds);

  const registered = Boolean(state.creds?.registered || state.creds?.me?.id);
  let pairRequested = false;

  if (mode === 'run' && !registered) {
    log('الحساب غير مربوط بعد! نفّذ: node index.js pair', 'ERROR');
    process.exit(1);
  }

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (mode === 'pair' && !registered && !pairRequested && qr) {
      pairRequested = true;
      try {
        const pairCode = await sock.requestPairingCode(CONFIG.phoneNumber);
        const fmt = pairCode?.match(/.{1,4}/g)?.join('-') || pairCode;
        console.log(`\n${C.g}${C.b}══════════════════════════════════════════${C.r}`);
        console.log(`${C.c}${C.b}🔑 كود الربط (+${CONFIG.phoneNumber}):  ${C.y}${fmt}${C.r}`);
        console.log(`${C.g}📲 واتساب ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف${C.r}`);
        console.log(`${C.g}${C.b}══════════════════════════════════════════${C.r}\n`);
      } catch (e) {
        pairRequested = false;
        log(`فشل طلب الكود: ${e.message}`, 'ERROR');
      }
    }

    const status = lastDisconnect?.error?.output?.statusCode;
    if (connection === 'open') {
      reconnecting = false;
      log(`تم الاتصال بنجاح! (+${CONFIG.phoneNumber}) v5.0.0 | ${ALL_QUESTIONS.length} سؤال ✅`, 'OK');
      startScheduler(sock);
      if (mode === 'pair') log('تم حفظ الجلسة! شغّل البوت بـ: pm2 start index.js --name azhar-bot', 'OK');
    }
    if (connection === 'close') {
      if (status === DisconnectReason.loggedOut || status === 401) {
        log('تم تسجيل الخروج (401). نفّذ: node index.js reset ثم أعد الربط.', 'ERROR');
        process.exit(1);
      }
      log(`انقطع الاتصال (${status || 'غير معروف'}). إعادة الاتصال...`, 'WARN');
      if (!reconnecting) {
        reconnecting = true;
        setTimeout(() => { reconnecting = false; start(mode); }, status === 515 ? 1500 : 5000);
      }
    }
  });

  // تتبع ذكي للفائزين في Poll (الأول + الثاني + الثالث)
  sock.ev.on('messages.update', async (updates) => {
    for (const { key, update } of updates) {
      if (!update?.pollUpdates || !key?.id) continue;
      const entry = activePolls.get(key.id);
      if (!entry) continue;
      try {
        const agg = getAggregateVotesInPollMessage({
          message: entry.msg.message,
          pollUpdates: update.pollUpdates
        });
        const winningOpt = agg.find(o => o.name === entry.correctText);
        if (!winningOpt?.voters?.length) continue;

        for (const rawVoter of winningOpt.voters) {
          const voter = jidNormalizedUser(rawVoter);
          if (entry.seenCorrect.has(voter)) continue;
          entry.seenCorrect.add(voter);
          const pos = entry.winners.length + 1;
          if (pos > 3) break;
          const pts = pos === 1 ? entry.pts : pos === 2 ? 5 : 3;
          entry.winners.push({ jid: voter, pts });
          if (entry.battleRef) {
            entry.battleRef.scores.set(voter, (entry.battleRef.scores.get(voter) || 0) + pts);
          }
          const u = awardPoints(voter, pts, entry.subject, nowInfo().ymd, true, pos === 1);
          if (pos === 1) {
            await sock.sendMessage(entry.jid, {
              text: `🥇 *أول إجابة صحيحة!* @${voter.split('@')[0]} (+${pts} نقطة)\n🏆 نقاطك: *${u.points}* | 🔥 السلسلة: *${u.streak} يوم* | ${getRank(u.points)}`,
              mentions: [voter]
            });
          }
        }
      } catch {}
    }
  });

  sock.ev.on('group-participants.update', async (ev) => {
    metaCache.delete(ev.id);
    if (ev.action !== 'add') return;
    const g = getGroup(ev.id); if (!g.welcomeEnabled) return;
    for (const p of ev.participants) {
      const uid = jidNormalizedUser(p);
      try { await sock.sendMessage(ev.id, { text: g.welcomeText.replace(/@user/g, `@${uid.split('@')[0]}`), mentions: [uid] }); } catch {}
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      try {
        if (!m.message || m.key.fromMe) continue;
        cacheMsg(m);
        const jid = m.key.remoteJid; if (!jid) continue;
        const isGroup = jid.endsWith('@g.us');
        const sender = senderOf(m);
        const body = txt(m); if (!body) continue;
        const startTime = Date.now();
        const reply = (text, o = {}) => sock.sendMessage(jid, { text, ...o }, { quoted: m });
        const hasPrefix = /^[!./]/.test(body);

        // التحقق من الإجابة النصية
        const activeQ = textQuizzes.get(jid);
        if (activeQ && !hasPrefix && isCorrectText(body, activeQ.a)) {
          clearTimeout(activeQ.timer);
          if (activeQ.pid) activePolls.delete(activeQ.pid);
          textQuizzes.delete(jid);
          const u = awardPoints(sender, activeQ.pts || 10, activeQ.subject, nowInfo().ymd, true, true);
          await reply(`🥇 صح يا @${sender.split('@')[0]}! (+${activeQ.pts || 10} نقطة)\n💡 ${activeQ.exp}\n🏆 نقاطك: *${u.points}* | 🔥 سلسلتك: *${u.streak} يوم*`, { mentions: [sender] });
          continue;
        }

        // حماية الجروب
        if (isGroup) {
          const g = getGroup(jid);
          const hasLink = g.antilink && /(https?:\/\/|chat\.whatsapp\.com|wa\.me\/)/i.test(body);
          const hasBad = g.antibad && BAD_WORDS.length > 0 && BAD_WORDS.some(w => body.includes(w));
          if (hasLink || hasBad) {
            const { isAdmin, isBotAdmin } = await getAdmins(sock, jid, sender);
            if (!isAdmin) {
              if (isBotAdmin) try { await sock.sendMessage(jid, { delete: m.key }); } catch {}
              await reply(hasLink ? `🚫 الروابط ممنوعة يا @${sender.split('@')[0]}.` : `⚠️ يُرجى الالتزام بالألفاظ الحسنة يا @${sender.split('@')[0]}.`, { mentions: [sender] });
              continue;
            }
          }
        }

        const cleaned = hasPrefix ? body.slice(1).trim() : body.trim();
        const [raw, ...rest] = cleaned.split(/\s+/);
        const cmd = norm(raw);
        const arg = rest.join(' ').trim();

        if (!hasPrefix && !QUICK_CMDS.has(raw.toLowerCase()) && !QUICK_CMDS.has(cmd)) continue;
        if (!hasPrefix && ADMIN_PREFIX_CMDS.has(cmd)) continue;

        // ===== الأوامر العامة =====
        if (['menu', 'منيو', 'اوامر', 'help', 'مساعده'].includes(cmd)) { await reply(mainMenu()); continue; }
        if (['1', '2', '3', '4', '5', '6'].includes(cmd)) { await reply(SECTIONS[cmd]); continue; }
        if (cmd === 'قسم') { await reply(SECTIONS[arg] || 'اكتب رقم من *1* إلى *6* فقط.'); continue; }
        if (cmd === 'ping' || cmd === 'بنج') { await reply(`⚡ البوت شغال وسريع!\n⏱️ زمن المعالجة: *${Date.now() - startTime}ms*\n📚 الأسئلة المحملة: *${ALL_QUESTIONS.length}*`); continue; }
        if (['وقت', 'تاريخ', 'اليوم'].includes(cmd)) { const n = nowInfo(); await reply(`🕰️ *${n.time}*\n🗓️ ${n.greg}\n🌙 ${n.hijri}`); continue; }
        if (cmd === 'دعاء') { await reply(`🤲 ${pick(DUAS)}`); continue; }
        if (cmd === 'ذكر') { await reply(`📿 ${pick(AZKAR)}`); continue; }
        if (cmd === 'خطة' || cmd === 'خطه') { await reply(studyPlanText()); continue; }
        if (cmd === 'منهج' || cmd === 'مواد') {
          const k = Object.keys(CURRICULUM).find(x => norm(x) === norm(arg));
          await reply(k ? CURRICULUM[k] : `📚 *مواد العلمي:*\n• ${Object.keys(CURRICULUM).join('\n• ')}\nمثال: \`!منهج توحيد\``);
          continue;
        }
        if (['جدول', 'جدول_الامتحانات'].includes(cmd)) {
          await reply(`📅 *جدول علمي (ترم أول 2026-2027):*\n\n${EXAMS.map(e => `• *${e.day} ${e.date}*\n  ↳ ${e.subject}`).join('\n')}`);
          continue;
        }
        if (cmd === 'امتحان') {
          const nx = nextExam();
          await reply(nx ? `⏳ *أقرب امتحان:*\n📅 ${nx.day} ${nx.date}\n📚 ${nx.subject}\n⏰ المتبقي: *${nx.days} يوم و${nx.hours} ساعة و${nx.mins} دقيقة*` : '✅ انتهت امتحانات الترم الأول!');
          continue;
        }
        if (cmd === 'بكره') {
          const tm = tmrExam();
          await reply(tm ? `🔔 *امتحان غدًا:* ${tm.day} ${tm.date}\n📚 ${tm.subject}` : '✅ لا يوجد امتحان غدًا.');
          continue;
        }
        if (cmd === 'احصائيات_البنك') {
          const lines = Object.entries(QUESTIONS_BY_SUBJECT).sort((a, b) => b[1].length - a[1].length).map(([s, arr]) => `• ${s}: *${arr.length}* سؤال`);
          await reply(`📊 *بنك الأسئلة (${ALL_QUESTIONS.length} سؤال — منها ${customQuestionsDB.length} مضاف):*\n\n${lines.join('\n')}`);
          continue;
        }
        if (cmd === 'مؤقت' || cmd === 'استراحة' || cmd === 'استراحه') {
          const tk = `${jid}|${sender}`; if (timers.has(tk)) { await reply('في مؤقت شغال! اكتب `إلغاء_مؤقت`'); continue; }
          const br = cmd.startsWith('استراح'), mins = Math.min(180, Math.max(1, parseInt(arg || (br ? '5' : '25'), 10)));
          timers.set(tk, setTimeout(async () => {
            timers.delete(tk);
            if (!br) { const u = getScore(sender); u.focus += mins; u.points += 5; saveS(); }
            await sock.sendMessage(jid, { text: br ? `☕ انتهت الاستراحة يا @${sender.split('@')[0]}!` : `⏰ خلصت جلسة التركيز (${mins}د) يا @${sender.split('@')[0]}! +5 نقاط`, mentions: [sender] });
          }, mins * 60000));
          await reply(`${br ? '☕ استراحة' : '⏳ جلسة تركيز'} *${mins} دقيقة*.\nبالتوفيق!`); continue;
        }
        if (['الغاء_مؤقت', 'إلغاء_مؤقت'].includes(cmd)) {
          const tk = `${jid}|${sender}`;
          if (timers.has(tk)) { clearTimeout(timers.get(tk)); timers.delete(tk); await reply('✅ تم إلغاء المؤقت.'); }
          else await reply('مفيش مؤقت شغال حاليًا.');
          continue;
        }
        if (cmd === 'تركيزي') { const u = getScore(sender); await reply(`⏳ تركيزك: *${u.focus} دقيقة* | نقاطك: *${u.points}*`); continue; }

        // ===== التحقق من قفل الأسئلة في الجروب =====
        const isQuizCmd = Boolean(QUIZ_MAP[cmd] || ['سؤال_اليوم', 'سؤال_نص', 'تحدي', 'منافسة', 'منافسه'].includes(cmd));
        const grp = isGroup ? getGroup(jid) : null;
        if (isQuizCmd && grp?.quizLocked) {
          const { isAdmin } = await getAdmins(sock, jid, sender);
          if (!isAdmin) { await reply('🔒 الأسئلة مقفولة مؤقتًا من الإدارة.'); continue; }
        }

        // ===== تشغيل الأسئلة =====
        if (QUIZ_MAP[cmd]) {
          const k = QUIZ_MAP[cmd];
          const q = pickQuestion(k, grp?.quizDiff || 'الكل');
          const mode = grp?.quizMode || 'poll';
          const dur = grp?.quizTimerSec || 45;
          if (mode === 'text') await sendTextQuiz(sock, jid, q, dur);
          else await sendPollQuiz(sock, jid, q?.subject || k, q, { durationSec: dur });
          continue;
        }
        if (cmd === 'سؤال_اليوم') {
          const q = getDailyQuestion(nowInfo().ymd, grp?.dailySubject || 'عام');
          await sendPollQuiz(sock, jid, `سؤال اليوم • ${q?.subject || 'عام'}`, q, { durationSec: grp?.quizTimerSec || 45 });
          continue;
        }
        if (cmd === 'تحدي') {
          await reply('🔥 *بدأ التحدي!* 5 أسئلة استطلاع رأي متتالية...');
          const pool = [...ALL_QUESTIONS].sort(() => Math.random() - 0.5).slice(0, 5);
          for (let i = 0; i < pool.length; i++) {
            setTimeout(() => sendPollQuiz(sock, jid, `تحدي ${i + 1}/5 • ${pool[i].subject}`, pool[i], { durationSec: 30, silentTimer: true }), i * 1700);
          }
          continue;
        }
        if (cmd === 'منافسة' || cmd === 'منافسه') {
          if (battles.has(jid)) { await reply('في منافسة شغالة حاليًا!'); continue; }
          const rounds = 3;
          const bState = { scores: new Map(), round: 0, total: rounds };
          battles.set(jid, bState);
          await reply(`⚔️ *بدأت المنافسة!* (${rounds} جولات — 25 ثانية لكل سؤال)`);
          const nextRound = async () => {
            if (bState.round >= bState.total) {
              battles.delete(jid);
              const ranked = [...bState.scores.entries()].sort((a, b) => b[1] - a[1]);
              const text = ranked.length
                ? `👑 *انتهت المنافسة! النتيجة النهائية:*\n${ranked.slice(0, 5).map(([u, pts], i) => `${['🥇', '🥈', '🥉'][i] || '•'} @${u.split('@')[0]} — *${pts}* نقطة`).join('\n')}`
                : '⌛ انتهت المنافسة بدون إجابات صحيحة.';
              await sock.sendMessage(jid, { text, mentions: ranked.slice(0, 5).map(([u]) => u) });
              return;
            }
            bState.round += 1;
            const q = pickQuestion(grp?.dailySubject || 'عام', grp?.quizDiff || 'الكل');
            await sendPollQuiz(sock, jid, `جولة ${bState.round}/${bState.total} • ${q.subject}`, q, {
              durationSec: 25,
              silentTimer: false,
              battleRef: { scores: bState.scores, onRoundDone: () => setTimeout(nextRound, 1500) }
            });
          };
          nextRound();
          continue;
        }
        if (cmd === 'سؤال_نص') {
          if (textQuizzes.has(jid)) { await reply('في سؤال شغال! اكتب `تلميح` أو `اجابة`.'); continue; }
          const q = pickQuestion('عام', grp?.quizDiff || 'الكل');
          await sendTextQuiz(sock, jid, q, grp?.quizTimerSec || 45);
          continue;
        }
        if (cmd === 'تلميح') {
          const q = textQuizzes.get(jid); if (!q) { await reply('لا يوجد سؤال حاليًا. اكتب `سؤال`.'); continue; }
          const words = q.a.trim().split(/\s+/);
          await reply(`💡 *تلميح:* تبدأ بـ *${q.a.trim().charAt(0)}...* (${words.length} ${words.length === 1 ? 'كلمة' : 'كلمات'})`); continue;
        }
        if (cmd === 'اجابة' || cmd === 'إجابة') {
          const q = textQuizzes.get(jid); if (!q) { await reply('لا يوجد سؤال حاليًا.'); continue; }
          clearTimeout(q.timer);
          if (q.pid) activePolls.delete(q.pid);
          textQuizzes.delete(jid);
          await reply(`✅ *الإجابة الصحيحة:* ${q.a}\n💡 ${q.exp}`); continue;
        }
        if (['نقاطي', 'بروفايل', 'رتبتي'].includes(cmd)) {
          const u = getScore(sender);
          const topSub = Object.entries(u.bySubject || {}).sort((a, b) => b[1] - a[1])[0];
          await reply(`╔═ *ملف الطالب* ═╗\n👤 @${sender.split('@')[0]}\n🎖️ الرتبة: *${getRank(u.points)}*\n🏅 النقاط: *${u.points}* | الفوز الأول: *${u.wins || 0}*\n✅ الإجابات الصحيحة: *${u.correct}*\n🔥 السلسلة: *${u.streak || 0} يوم* (أعلى: ${u.bestStreak || 0})\n⏳ التركيز: *${u.focus}د*\n${topSub ? `📚 أقوى مادة: *${topSub[0]}* (${topSub[1]} صح)` : ''}`, { mentions: [sender] });
          continue;
        }
        if (cmd === 'top' || cmd === 'ترتيب') {
          const l = Object.entries(scoresDB).sort((a, b) => b[1].points - a[1].points).slice(0, 10);
          await reply(l.length ? `🏆 *لوحة المتصدرين:*\n${l.map(([u, d], i) => `${i + 1}. @${u.split('@')[0]} — *${d.points}* ن (${getRank(d.points)})`).join('\n')}` : 'لا توجد نقاط بعد.', { mentions: l.map(([u]) => u) });
          continue;
        }

        // ===== أوامر الجروب فقط =====
        if (!isGroup) continue;
        const g = grp;
        const { isAdmin, isBotAdmin, meta } = await getAdmins(sock, jid, sender);
        if (cmd === 'rules' || cmd === 'قوانين') { await reply(`📜 *القوانين:*\n${g.rules}`); continue; }
        if (cmd === 'مهام') { await reply(g.tasks.length ? g.tasks.map((t, i) => `${i + 1}. ${t.done ? '✅' : '⬜'} ${t.text}`).join('\n') : 'لا توجد مهام.'); continue; }
        if (cmd === 'ملخصات') { await reply(Object.keys(g.notes).length ? `📄 *الملخصات:*\n• ${Object.keys(g.notes).join('\n• ')}` : 'لا توجد ملخصات.'); continue; }
        if (cmd === 'ملخص') { await reply(g.notes[arg] ? `📄 *${arg}*\n\n${g.notes[arg]}` : 'الملخص غير موجود.'); continue; }

        if (!isAdmin) continue;
        if (cmd === 'info') {
          await reply(`ℹ️ *${meta?.subject}*\n• الأعضاء: ${meta?.participants?.length || 0}\n• وضع الأسئلة: *${g.quizMode}* | المؤقت: *${g.quizTimerSec}ث* | الصعوبة: *${g.quizDiff}*\n• قفل الأسئلة: ${g.quizLocked ? '🔒' : '🔓'} | اليومي: ${g.dailyQuiz ? '✅' : '❌'} (${g.dailySubject})\n• التذكير: ${g.examReminder ? '✅' : '❌'} | مضاد الروابط: ${g.antilink ? '✅' : '❌'} | الترحيب: ${g.welcomeEnabled ? '✅' : '❌'}`);
          continue;
        }
        // === أنظمة التحكم في الأسئلة ===
        if ((cmd === 'وضع_الاسئله' || cmd === 'وضع_الاسئلة') && ['poll', 'text'].includes(arg.toLowerCase())) {
          g.quizMode = arg.toLowerCase(); saveG();
          await reply(`✅ تم تغيير وضع الأسئلة إلى: *${g.quizMode === 'poll' ? 'استطلاع رأي (Poll)' : 'كتابي (Text)'}*`); continue;
        }
        if (cmd === 'وقت_السؤال') {
          const sec = parseInt(arg, 10);
          if (!sec || sec < 20 || sec > 180) { await reply('اختر رقمًا بين *20* و*180* ثانية.'); continue; }
          g.quizTimerSec = sec; saveG();
          await reply(`✅ تم ضبط وقت السؤال على *${sec} ثانية*.`); continue;
        }
        if ((cmd === 'قفل_الاسئله' || cmd === 'قفل_الاسئلة') && ['on', 'off'].includes(arg)) {
          g.quizLocked = arg === 'on'; saveG();
          await reply(g.quizLocked ? '🔒 تم قفل الأسئلة على الأعضاء.' : '🔓 تم فتح الأسئلة للجميع.'); continue;
        }
        if ((cmd === 'صعوبه' || cmd === 'صعوبة') && ['سهل', 'متوسط', 'صعب', 'الكل'].includes(arg)) {
          g.quizDiff = arg; saveG();
          await reply(`✅ تم ضبط مستوى الصعوبة على: *${arg}*`); continue;
        }
        if (cmd === 'ماده_يوميه' || cmd === 'مادة_يومية') {
          const valid = ['عام', ...Object.keys(CURRICULUM)];
          const matched = valid.find(v => norm(v) === norm(arg));
          if (!matched) { await reply(`اختر مادة صحيحة أو *عام*:\n${valid.join(' • ')}`); continue; }
          g.dailySubject = matched; saveG();
          await reply(`✅ السؤال اليومي سيكون في مادة: *${matched}*`); continue;
        }
        if (cmd === 'اضف_سؤال') {
          const parts = arg.split('|').map(s => s.trim());
          if (parts.length < 7) {
            await reply('الاستخدام:\n`!اضف_سؤال مادة | نص السؤال | خ1 | خ2 | خ3 | خ4 | رقم_الصح(1-4) | شرح`');
            continue;
          }
          const [sub, qText, o1, o2, o3, o4, ansIdxRaw, expText = 'سؤال مضاف من الإدارة'] = parts;
          const ansIdx = parseInt(ansIdxRaw, 10) - 1;
          if (![0, 1, 2, 3].includes(ansIdx)) { await reply('رقم الإجابة الصحيحة لازم يكون من 1 إلى 4.'); continue; }
          const newQ = { subject: sub, q: qText, opts: [o1, o2, o3, o4], a: ansIdx, exp: expText, diff: 'متوسط' };
          customQuestionsDB.push(newQ);
          saveCustomQ();
          registerQuestion(newQ);
          await reply(`✅ تم حفظ السؤال وإضافته فورًا للبنك!\n📚 إجمالي الأسئلة الآن: *${ALL_QUESTIONS.length}*`); continue;
        }
        if (cmd === 'تصفير_النقاط') {
          resetAllScores();
          await reply('🗑️ تم تصفير جميع النقاط ولوحة المتصدرين بنجاح.'); continue;
        }
        // === أوامر إدارة الجروب ===
        if (cmd === 'tagall' || cmd === 'منشن') {
          const members = (meta?.participants || []).map(p => jidNormalizedUser(p.id));
          await sock.sendMessage(jid, { text: `📢 *${arg || 'انتباه للجميع!'}*\n\n${members.map(id => `@${id.split('@')[0]}`).join(' ')}`, mentions: members }); continue;
        }
        if (cmd === 'hidetag') {
          const members = (meta?.participants || []).map(p => jidNormalizedUser(p.id));
          await sock.sendMessage(jid, { text: arg || '📢 تنبيه من الإدارة!', mentions: members }); continue;
        }
        if (cmd === 'تذكير_امتحان' && ['on', 'off'].includes(arg)) { g.examReminder = arg === 'on'; saveG(); await reply(`✅ التذكير: ${arg}`); continue; }
        if (cmd === 'يومي' && ['on', 'off'].includes(arg)) { g.dailyQuiz = arg === 'on'; saveG(); await reply(`✅ السؤال اليومي: ${arg}`); continue; }
        if (cmd === 'تيست_تذكير') { const msg = buildReminderText(8); await reply(msg || 'لا يوجد تذكير متاح حاليًا.'); continue; }
        if (cmd === 'antilink' && ['on', 'off'].includes(arg)) { g.antilink = arg === 'on'; saveG(); await reply(`✅ مضاد الروابط: ${arg}`); continue; }
        if (cmd === 'antibad' && ['on', 'off'].includes(arg)) { g.antibad = arg === 'on'; saveG(); await reply(`✅ مضاد الألفاظ: ${arg}`); continue; }
        if (cmd === 'welcome' && ['on', 'off'].includes(arg)) { g.welcomeEnabled = arg === 'on'; saveG(); await reply(`✅ الترحيب: ${arg}`); continue; }
        if (cmd === 'setrules' && arg) { g.rules = arg; saveG(); await reply('✅ تم تحديث القوانين.'); continue; }
        if (cmd === 'setwelcome' && arg) { g.welcomeText = arg; saveG(); await reply('✅ تم تحديث رسالة الترحيب.'); continue; }
        if (cmd === 'addnote') { const [t, ...c] = arg.split('|'); if (t?.trim() && c.join('|').trim()) { g.notes[t.trim()] = c.join('|').trim(); saveG(); await reply(`✅ حُفظ: *${t.trim()}*`); } else await reply('الاستخدام: `!addnote عنوان | نص`'); continue; }
        if (cmd === 'حذف_ملخص') { if (g.notes[arg]) { delete g.notes[arg]; saveG(); await reply(`🗑️ حُذف: *${arg}*`); } else await reply('غير موجود.'); continue; }
        if ((cmd === 'مهمة' || cmd === 'مهمه') && arg) { g.tasks.push({ text: arg, done: false }); saveG(); await reply('✅ أُضيفت المهمة.'); continue; }
        if (cmd === 'تم') { const i = +arg - 1; if (g.tasks[i]) { g.tasks[i].done = true; saveG(); await reply('✅ تم تعليمها كمكتملة.'); } continue; }
        if (cmd === 'حذف_مهمه' || cmd === 'حذف_مهمة') { const i = +arg - 1; if (g.tasks[i]) { g.tasks.splice(i, 1); saveG(); await reply('🗑️ حُذفت المهمة.'); } continue; }

        if (!isBotAdmin) { if (['open', 'close', 'kick', 'promote', 'demote', 'warn', 'link', 'revoke'].includes(cmd)) await reply('⚠️ ارفع البوت مشرفًا أولًا.'); continue; }
        if (cmd === 'open') { await sock.groupSettingUpdate(jid, 'not_announcement'); await reply('🔓 تم الفتح.'); continue; }
        if (cmd === 'close') {
          await sock.groupSettingUpdate(jid, 'announcement');
          const ms = parseDur(arg);
          if (ms) setTimeout(async () => { try { await sock.groupSettingUpdate(jid, 'not_announcement'); await sock.sendMessage(jid, { text: '🔓 تم الفتح تلقائيًا.' }); } catch {} }, ms);
          await reply(ms ? `🔒 قُفل لمدة *${arg}*.` : '🔒 تم القفل.'); continue;
        }
        if (cmd === 'link') { await reply(`https://chat.whatsapp.com/${await sock.groupInviteCode(jid)}`); continue; }
        if (cmd === 'revoke') { await sock.groupRevokeInvite(jid); await reply('🔄 تم تغيير رابط الجروب بنجاح.'); continue; }
        if (cmd === 'warn') {
          const t = targetOf(m); if (!t) { await reply('منشن العضو أو رد عليه.'); continue; }
          g.warnings[t] = (g.warnings[t] || 0) + 1; saveG();
          if (g.warnings[t] >= 3) { g.warnings[t] = 0; saveG(); await sock.groupParticipantsUpdate(jid, [t], 'remove'); await reply(`🚨 طرد @${t.split('@')[0]} (3/3).`, { mentions: [t] }); }
          else await reply(`⚠️ تحذير @${t.split('@')[0]} (${g.warnings[t]}/3).`, { mentions: [t] });
          continue;
        }
        if (cmd === 'unwarn') { const t = targetOf(m); if (t) { g.warnings[t] = Math.max(0, (g.warnings[t] || 0) - 1); saveG(); await reply(`✅ @${t.split('@')[0]}: ${g.warnings[t]}/3`, { mentions: [t] }); } continue; }
        if (['kick', 'promote', 'demote'].includes(cmd)) {
          const t = targetOf(m); if (!t) { await reply('منشن العضو أو رد عليه.'); continue; }
          await sock.groupParticipantsUpdate(jid, [t], cmd === 'kick' ? 'remove' : cmd);
          await reply(`✅ تم التنفيذ على @${t.split('@')[0]}.`, { mentions: [t] });
        }
      } catch (e) { log(`خطأ: ${e.message}`, 'ERROR'); }
    }
  });
}

banner();
const cmd = (process.argv[2] || 'run').toLowerCase();
if (cmd === 'reset') { fs.rmSync(CONFIG.authDir, { recursive: true, force: true }); log('تم مسح الجلسة.', 'OK'); process.exit(0); }
if (cmd === 'status') { const n = nowInfo(); console.log(`${n.time} | ${n.greg} | ${n.hijri} | ${ALL_QUESTIONS.length} سؤال`); process.exit(0); }
process.on('uncaughtException', (e) => log(e.message, 'ERROR'));
process.on('unhandledRejection', (e) => log(String(e), 'ERROR'));
process.on('SIGINT', () => { if (remLoop) clearInterval(remLoop); process.exit(0); });
start(cmd === 'pair' ? 'pair' : 'run');