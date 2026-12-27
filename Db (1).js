import fs from 'fs';
import { CONFIG } from './config.js';

const CUSTOM_Q_FILE = './custom_questions.json';

const loadJ = (f, fb) => {
  try {
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : fb;
  } catch {
    return fb;
  }
};

const saveJ = (f, d) => {
  try {
    fs.writeFileSync(f, JSON.stringify(d, null, 2));
  } catch {}
};

export const groupsDB = loadJ(CONFIG.files.groups, {});
export const scoresDB = loadJ(CONFIG.files.scores, {});
export const customQuestionsDB = loadJ(CUSTOM_Q_FILE, []);

let gTimer = null;
let sTimer = null;

export const saveG = () => {
  clearTimeout(gTimer);
  gTimer = setTimeout(() => saveJ(CONFIG.files.groups, groupsDB), 400);
};

export const saveS = () => {
  clearTimeout(sTimer);
  sTimer = setTimeout(() => saveJ(CONFIG.files.scores, scoresDB), 400);
};

export const saveCustomQ = () => {
  saveJ(CUSTOM_Q_FILE, customQuestionsDB);
};

export const getGroup = (id) => {
  if (!groupsDB[id]) {
    groupsDB[id] = {
      examReminder: true,
      dailyQuiz: true,
      dailySubject: 'عام',
      quizMode: 'poll',      // 'poll' | 'text'
      quizTimerSec: 45,      // 20..180 seconds
      quizLocked: false,     // pause quizzes for non-admins
      quizDiff: 'الكل',      // 'سهل' | 'متوسط' | 'صعب' | 'الكل'
      welcomeEnabled: true,
      welcomeText: 'أهلاً بك يا @user في جروب *تانية ثانوي أزهر - علمي* 🧪\nاكتب *منيو* لعرض الأوامر.',
      rules: '١. الاحترام المتبادل.\n٢. الالتزام بالمذاكرة.\n٣. ممنوع الروابط العشوائية.',
      antilink: false,
      antibad: false,
      warnings: {},
      notes: {},
      tasks: []
    };
    saveG();
  }
  const g = groupsDB[id];
  if (g.quizMode === undefined) g.quizMode = 'poll';
  if (g.quizTimerSec === undefined) g.quizTimerSec = 45;
  if (g.quizLocked === undefined) g.quizLocked = false;
  if (g.dailySubject === undefined) g.dailySubject = 'عام';
  if (g.quizDiff === undefined) g.quizDiff = 'الكل';
  return g;
};

export const getScore = (id) => {
  if (!scoresDB[id]) {
    scoresDB[id] = {
      points: 0,
      focus: 0,
      correct: 0,
      wins: 0,
      streak: 0,
      lastDay: '',
      bestStreak: 0,
      bySubject: {}
    };
  }
  return scoresDB[id];
};

export const getRank = (points) => {
  if (points >= 500) return '👑 أسطورة الأزهر';
  if (points >= 250) return '🔥 عبقري';
  if (points >= 120) return '⭐ متفوق';
  if (points >= 40) return '📚 مجتهد';
  return '🌱 مبتدئ';
};

export const diffPoints = (diff = 'متوسط') => {
  if (diff === 'صعب') return 20;
  if (diff === 'سهل') return 10;
  return 15;
};

export const awardPoints = (userId, points, subject, ymd, isCorrect = true, isFirstWin = false) => {
  const u = getScore(userId);
  u.points += points;
  if (isFirstWin) u.wins = (u.wins || 0) + 1;
  if (isCorrect) {
    u.correct += 1;
    if (subject) u.bySubject[subject] = (u.bySubject[subject] || 0) + 1;
    if (u.lastDay !== ymd) {
      const yesterday = new Date(Date.parse(ymd) - 86400000).toISOString().slice(0, 10);
      u.streak = u.lastDay === yesterday ? u.streak + 1 : 1;
      u.lastDay = ymd;
      if (u.streak > (u.bestStreak || 0)) u.bestStreak = u.streak;
    }
  }
  saveS();
  return u;
};

export const resetAllScores = () => {
  for (const k of Object.keys(scoresDB)) delete scoresDB[k];
  saveJ(CONFIG.files.scores, scoresDB);
};