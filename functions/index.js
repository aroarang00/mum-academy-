/* 뮤엠 학부모 푸시 알림
 * 학부모 칸(pv/{열쇠})에 새 피드백·알림장·답장이 들어오면 그 아이 학부모 폰(pv/{열쇠}/fcm)으로 보낸다.
 * 같은 날·같은 과목은 한 번만 (pushLog에 기록) — 선생님이 저장을 여러 번 눌러도 알림은 1번.
 */
const { onValueWritten } = require('firebase-functions/v2/database');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');

admin.initializeApp();
setGlobalOptions({ region: 'asia-southeast1', maxInstances: 3, memory: '256MiB' });

const DB = { instance: 'mum-academy-9e691-default-rtdb', region: 'asia-southeast1' };
const SITE = 'https://mumacademy.kr/';
const ACAD = { eng: '영어', kor: '국어' };

/* 한국 날짜 YYYY-MM-DD */
function kstDate(offsetDays = 0) {
  const d = new Date(Date.now() + 9 * 3600 * 1000 + offsetDays * 86400000);
  return d.toISOString().slice(0, 10);
}
const isRecent = date => date >= kstDate(-1) && date <= kstDate(1);   // 어제~내일만 (예전 기록 다시 올릴 때 알림 폭탄 방지)

/* 한 번만 보내기 — 이미 보냈으면 false */
async function once(key) {
  const r = await admin.database().ref('pushLog/' + key).transaction(v => (v ? undefined : Date.now()));
  return r.committed;
}

async function sendTo(t, title, body, tag) {
  const db = admin.database();
  const sn = await db.ref('pv/' + t + '/fcm').once('value');
  const subs = sn.val() || {};
  const ids = Object.keys(subs).filter(id => subs[id] && subs[id].tok);
  if (!ids.length) return 0;
  const res = await admin.messaging().sendEachForMulticast({
    tokens: ids.map(id => subs[id].tok),
    notification: { title, body },
    data: { tag: tag || 'mum' },
    webpush: {
      notification: { icon: SITE + 'icon-192.png', badge: SITE + 'icon-192.png', tag: tag || 'mum' },
      fcmOptions: { link: SITE + '?p=' + t },
    },
  });
  // 더 이상 안 쓰는 폰(앱 지움·알림 끔)은 정리
  const dead = {};
  res.responses.forEach((r, i) => {
    const c = r.error && r.error.code;
    if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token' || c === 'messaging/invalid-argument') dead[ids[i]] = null;
  });
  if (Object.keys(dead).length) await db.ref('pv/' + t + '/fcm').update(dead);
  return res.successCount;
}

async function childName(t) {
  const sn = await admin.database().ref('pv/' + t + '/s/name').once('value');
  return sn.val() || '우리 아이';
}

/* 피드백·알림장 */
exports.pushFeedback = onValueWritten({ ref: '/pv/{t}/rv/{date}', ...DB }, async (ev) => {
  const { t, date } = ev.params;
  if (!isRecent(date)) return;
  const before = ev.data.before.val() || {};
  const after = ev.data.after.val() || {};
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  const name = await childName(t);
  const md = Number(date.slice(5, 7)) + '/' + Number(date.slice(8, 10));
  for (const acad of ['eng', 'kor']) {
    const a = after[acad], b = before[acad];
    if (!a) continue;
    const subj = ACAD[acad];
    // 새 피드백 (그날 그 과목 처음)
    if (!b && await once(`${t}/${date}_${acad}_fb`)) {
      const note = (a.notice || '').trim();
      if (note) await once(`${t}/${date}_${acad}_nt`);   // 알림장도 같이 왔으면 한 번에
      await sendTo(t, `📝 ${name} ${subj} 수업 피드백`, note ? `${md} 피드백이 올라왔어요. 📒 알림장도 확인해 주세요.` : `${md} 수업 피드백이 올라왔어요.`, `fb_${date}_${acad}`);
      continue;
    }
    // 피드백은 이미 있었고 알림장이 새로 생김
    const nNew = (a.notice || '').trim(), nOld = ((b && b.notice) || '').trim();
    if (nNew && !nOld && await once(`${t}/${date}_${acad}_nt`)) {
      await sendTo(t, `📒 ${name} ${subj} 알림장`, nNew.length > 60 ? nNew.slice(0, 60) + '…' : nNew, `nt_${date}_${acad}`);
    }
  }
});

/* 메시지 답장 */
exports.pushReply = onValueWritten({ ref: '/pv/{t}/msgs/{k}', ...DB }, async (ev) => {
  const { t, k } = ev.params;
  const before = ev.data.before.val() || {};
  const after = ev.data.after.val() || {};
  const r = (after.reply || '').trim();
  if (!r || (before.reply || '').trim()) return;
  if (!(await once(`${t}/reply_${k}`))) return;
  const name = await childName(t);
  await sendTo(t, `↩ ${name} 선생님 답장`, r.length > 60 ? r.slice(0, 60) + '…' : r, `re_${k}`);
});
