/* 뮤엠 학부모 푸시 알림
 * 학부모 칸(pv/{열쇠})에 새 피드백·알림장·답장이 들어오면 그 아이 학부모 폰(pv/{열쇠}/fcm)으로 보낸다.
 * 같은 날·같은 과목은 한 번만 (pushLog에 기록) — 선생님이 저장을 여러 번 눌러도 알림은 1번.
 */
const { onValueWritten } = require('firebase-functions/v2/database');
const { setGlobalOptions } = require('firebase-functions/v2');
const { initializeApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const { getMessaging } = require('firebase-admin/messaging');
const { getAuth } = require('firebase-admin/auth');
const { getStorage } = require('firebase-admin/storage');

initializeApp();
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
  const r = await getDatabase().ref('pushLog/' + key).transaction(v => (v ? undefined : Date.now()));
  return r.committed;
}

async function sendTo(t, title, body, tag) {
  const db = getDatabase();
  const sn = await db.ref('pv/' + t + '/fcm').once('value');
  const subs = sn.val() || {};
  const ids = Object.keys(subs).filter(id => subs[id] && subs[id].tok);
  if (!ids.length) return 0;
  const res = await getMessaging().sendEachForMulticast({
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
  const sn = await getDatabase().ref('pv/' + t + '/s/name').once('value');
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
      if (acad === 'eng') await sendTo(t, `📝 ${name} · English Class Feedback`, note ? `${md} feedback is up. 📒 Please check the notice, too.` : `${md} class feedback is up.`, `fb_${date}_${acad}`);
      else await sendTo(t, `📝 ${name} ${subj} 수업 피드백`, note ? `${md} 피드백이 올라왔어요. 📒 알림장도 확인해 주세요.` : `${md} 수업 피드백이 올라왔어요.`, `fb_${date}_${acad}`);
      continue;
    }
    // 피드백은 이미 있었고 알림장이 새로 생김
    const nNew = (a.notice || '').trim(), nOld = ((b && b.notice) || '').trim();
    if (nNew && !nOld && await once(`${t}/${date}_${acad}_nt`)) {
      await sendTo(t, acad === 'eng' ? `📒 ${name} · English Notice` : `📒 ${name} ${subj} 알림장`, nNew.length > 60 ? nNew.slice(0, 60) + '…' : nNew, `nt_${date}_${acad}`);
    }
  }
});

/* 월말 리포트 — 처음 올라왔을 때 한 번 (고쳐서 다시 올린 건 안 알림) */
exports.pushReport = onValueWritten({ ref: '/pv/{t}/rep/{k}', ...DB }, async (ev) => {
  const { t, k } = ev.params;
  const after = ev.data.after.val();
  if (!after || ev.data.before.exists() || !after.pub || !fresh(after.pub)) return;
  if (!(await once(`${t}/rep_${k}`))) return;
  const m = Number(String(after.ym || '').slice(5, 7)) || '';
  const name = await childName(t);
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  if (after.acad === 'eng') await sendTo(t, `📄 ${name} · ${MON[m - 1] || ''} English Report`, 'The monthly report is up.', `rep_${k}`);   // 영어는 영어로
  else await sendTo(t, `📄 ${name} ${m}월 ${ACAD[after.acad] || ''} 리포트`, '한 달 리포트가 올라왔어요. 확인해 주세요.', `rep_${k}`);
});

/* 메시지 답장 */
exports.pushReply = onValueWritten({ ref: '/pv/{t}/msgs/{k}', ...DB }, async (ev) => {
  const { t, k } = ev.params;
  const before = ev.data.before.val() || {};
  const after = ev.data.after.val() || {};
  // 학원이 먼저 보낸 글 (out) — 새로 생겼을 때 한 번
  if (after.out) {
    const text = String(after.msg || '').trim();
    if (ev.data.before.exists() || !text || !fresh(after.ts)) return;
    if (!(await once(`${t}/out_${k}`))) return;
    await sendTo(t, `💌 ${await childName(t)} 선생님이 보낸 글`, cut60(text), `out_${k}`);
    return;
  }
  const r = (after.reply || '').trim();
  if (!r || (before.reply || '').trim()) return;
  if (!(await once(`${t}/reply_${k}`))) return;
  const name = await childName(t);
  await sendTo(t, `↩ ${name} 선생님 답장`, r.length > 60 ? r.slice(0, 60) + '…' : r, `re_${k}`);
});

/* ── 선생님 푸시 ──
 * 선생님 폰: staffFcm/{uid}/{id} = { tok, ts } (선생님 방 [알림 켜기])
 * ① 학부모 메시지(messages/{k}) → 선생님 모두
 * ② 선생님 방 새 글·새 댓글(staffNotes/{id}) → 쓴 사람 빼고 모두
 */
const { onValueCreated } = require('firebase-functions/v2/database');
const STAFF_LINK = SITE + '?staff';
const cut60 = s => { s = String(s || '').trim().replace(/\s+/g, ' '); return s.length > 60 ? s.slice(0, 60) + '…' : s; };
const fresh = ts => !ts || Date.now() - Number(ts) < 3600 * 1000;   // 1시간 넘은 건 안 보냄 (복구·정리 때 알림 폭탄 방지)

async function staffUids(except) {
  const st = (await getDatabase().ref('staff').once('value')).val() || {};
  return Object.keys(st).filter(u => u !== except);
}
async function sendToStaff(uids, title, body, tag) {
  const db = getDatabase();
  const list = [];   // [uid, id, tok]
  for (const uid of uids) {
    const subs = (await db.ref('staffFcm/' + uid).once('value')).val() || {};
    Object.keys(subs).forEach(id => { if (subs[id] && subs[id].tok) list.push([uid, id, subs[id].tok]); });
  }
  if (!list.length) return 0;
  const res = await getMessaging().sendEachForMulticast({
    tokens: list.map(x => x[2]),
    notification: { title, body },
    data: { tag: tag || 'mum-staff' },
    webpush: {
      notification: { icon: SITE + 'icon-192.png', badge: SITE + 'icon-192.png', tag: tag || 'mum-staff' },
      fcmOptions: { link: STAFF_LINK },
    },
  });
  const dead = {};
  res.responses.forEach((r, i) => {
    const c = r.error && r.error.code;
    if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token' || c === 'messaging/invalid-argument') dead['staffFcm/' + list[i][0] + '/' + list[i][1]] = null;
  });
  if (Object.keys(dead).length) await db.ref().update(dead);
  return res.successCount;
}

exports.pushStaffMsg = onValueCreated({ ref: '/messages/{k}', ...DB }, async (ev) => {
  const { k } = ev.params;
  const m = ev.data.val() || {};
  const text = String(m.msg || '').trim();
  if (m.out) return;   // 학원이 학부모에게 보낸 글의 사본 — 선생님들께는 안 알림
  if (!text || !fresh(m.ts)) return;
  if (!(await once(`staff/msg_${k}`))) return;
  await sendToStaff(await staffUids(), `💬 ${m.from || '학부모'} 학부모님 메시지`, cut60(text), `msg_${k}`);
});

exports.pushStaffNote = onValueWritten({ ref: '/staffNotes/{id}', ...DB }, async (ev) => {
  const { id } = ev.params;
  const b = ev.data.before.val(), a = ev.data.after.val();
  if (!a) return;
  const kid = a.sname ? a.sname + ' · ' : '';
  // 새 글
  if (!b && a.text && fresh(a.ts) && await once(`staff/sn_${id}`)) {
    await sendToStaff(await staffUids(a.uid), `🗒️ 선생님 방 · ${a.by || '선생님'}`, kid + cut60(a.text), `sn_${id}`);
  }
  // 새 댓글
  const bc = (b && b.comments) || {}, ac = a.comments || {};
  for (const [cid, c] of Object.entries(ac)) {
    if (bc[cid] || !c || !c.text || !fresh(c.ts)) continue;
    if (!(await once(`staff/snc_${id}_${cid}`))) continue;
    await sendToStaff(await staffUids(c.uid), `💬 선생님 방 댓글 · ${c.by || '선생님'}`, kid + cut60(c.text), `snc_${id}_${cid}`);
  }
});

/* ── 직원 관리 (원장님 화면에서 부름) ──
 * 원장님이 앱에서 선생님을 추가·내보내기 → 콘솔에 들어갈 필요 없음.
 * 내보내기 = staff 칸 삭제(그 순간 데이터 접근 막힘) + 계정 사용 중지 + 로그인 끊기.
 */
const { onCall, HttpsError } = require('firebase-functions/v2/https');

async function mustOwner(req) {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', '로그인이 필요해요');
  const r = (await getDatabase().ref('staff/' + uid).once('value')).val();
  if (r !== 'owner') throw new HttpsError('permission-denied', '원장님만 할 수 있어요');
  return uid;
}

exports.staffList = onCall(async (req) => {
  const me = await mustOwner(req);
  const db = getDatabase();
  const [st, nm] = await Promise.all([db.ref('staff').once('value'), db.ref('staffNames').once('value')]);
  const staff = st.val() || {}, names = nm.val() || {};
  const out = [];
  for (const uid of Object.keys(staff)) {
    let email = '', last = '';
    try { const u = await getAuth().getUser(uid); email = u.email || ''; last = u.metadata.lastSignInTime || ''; } catch (e) { email = '(계정 없음)'; }
    out.push({ uid, role: staff[uid], name: names[uid] || '', email, last, me: uid === me });
  }
  return { list: out };
});

exports.staffAdd = onCall(async (req) => {
  await mustOwner(req);
  const email = String((req.data && req.data.email) || '').trim().toLowerCase();
  const password = String((req.data && req.data.password) || '');
  const name = String((req.data && req.data.name) || '').trim().slice(0, 20);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpsError('invalid-argument', '이메일 모양이 맞지 않아요');
  if (password.length < 6) throw new HttpsError('invalid-argument', '비밀번호는 6자 이상으로 해 주세요');
  if (!name) throw new HttpsError('invalid-argument', '선생님 이름을 적어 주세요');
  let user, again = false;
  try {
    user = await getAuth().getUserByEmail(email);
    again = true;
  } catch (e) {
    if (e.code !== 'auth/user-not-found') throw new HttpsError('internal', '계정 확인 오류: ' + e.message);
  }
  const db = getDatabase();
  if (user) {
    const r = (await db.ref('staff/' + user.uid).once('value')).val();
    if (r === 'owner') throw new HttpsError('failed-precondition', '원장님 계정이에요');
    if (r === 'teacher') throw new HttpsError('already-exists', '이미 등록된 선생님이에요');
    await getAuth().updateUser(user.uid, { password, disabled: false });   // 예전에 내보낸 선생님 다시 오는 경우
  } else {
    user = await getAuth().createUser({ email, password, disabled: false });
  }
  await db.ref().update({ ['staff/' + user.uid]: 'teacher', ['staffNames/' + user.uid]: name });
  return { uid: user.uid, again };
});

exports.staffRemove = onCall(async (req) => {
  const me = await mustOwner(req);
  const uid = String((req.data && req.data.uid) || '');
  if (!uid) throw new HttpsError('invalid-argument', '누구를 내보낼지 몰라요');
  if (uid === me) throw new HttpsError('failed-precondition', '나 자신은 내보낼 수 없어요');
  const db = getDatabase();
  const r = (await db.ref('staff/' + uid).once('value')).val();
  if (r === 'owner') throw new HttpsError('failed-precondition', '원장님 계정은 여기서 내보낼 수 없어요');
  await db.ref('staff/' + uid).remove();   // ← 이 순간부터 규칙상 데이터 접근 불가
  await db.ref('staffFcm/' + uid).remove().catch(() => {});   // 내보낸 선생님 폰엔 알림 안 가게
  try {
    await getAuth().updateUser(uid, { disabled: true });
    await getAuth().revokeRefreshTokens(uid);
  } catch (e) {
    if (e.code !== 'auth/user-not-found') console.warn('계정 사용 중지 오류', uid, e.message);
  }
  return { ok: true };
});

/* ── 매일 자동 백업 ──
 * 새벽 3시(한국) 데이터베이스 전체를 Storage backups/ 에 gzip JSON 으로. 30일 지난 건 지움.
 * 원장님 화면 [지금 백업] = backupReq/{id} 에 숫자 쓰기 → 같은 백업을 바로 함.
 * 되살리기: 콘솔 Storage → backups/ 파일 내려받기 → 압축 풀기 → firebase database:set / 파일.json
 */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const zlib = require('zlib');
const BACKUP_KEEP_DAYS = 30;

async function doBackup(kind) {
  const db = getDatabase();
  const started = Date.now();
  try {
    const snap = await db.ref('/').once('value');
    const all = snap.val() || {};
    delete all.pushLog;   // 알림 중복 방지 기록은 백업할 필요 없음
    const body = zlib.gzipSync(Buffer.from(JSON.stringify(all)));
    const stamp = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 16).replace('T', '_').replace(':', '');
    const name = `backups/${stamp}_${kind}.json.gz`;
    const bucket = getStorage().bucket();
    await bucket.file(name).save(body, { contentType: 'application/gzip', resumable: false, metadata: { cacheControl: 'no-store' } });
    // 오래된 백업 정리
    const [files] = await bucket.getFiles({ prefix: 'backups/' });
    const cut = Date.now() - BACKUP_KEEP_DAYS * 86400000;
    let removed = 0;
    for (const f of files) {
      const t = Date.parse(f.metadata && f.metadata.timeCreated);
      if (t && t < cut) { await f.delete().catch(() => {}); removed++; }
    }
    const info = { ok: true, ts: Date.now(), kind, file: name, bytes: body.length, count: files.length - removed, ms: Date.now() - started };
    await db.ref('backupLog/last').set(info);
    if (kind === 'auto') await prunePhotos().catch(e => console.error('사진 정리 실패', e));
    return info;
  } catch (e) {
    console.error('백업 실패', e);
    await db.ref('backupLog/last').set({ ok: false, ts: Date.now(), kind, err: String(e && e.message || e).slice(0, 300) }).catch(() => {});
    return null;
  }
}

/* 피드백 사진(Storage fb/날짜/…) — 설정 '테스트지 사진' 보관 기간(개월, 0 = 계속)이 지난 날짜 폴더는 지움.
 * 데이터베이스 쪽 사진 주소는 앱이 저장할 때 같은 기준으로 지움 (pruneOldRVImages). */
async function prunePhotos() {
  const m = Number((await getDatabase().ref('settings/retention/photo').once('value')).val() ?? 3);
  if (!m) return 0;
  const cut = new Date(Date.now() + 9 * 3600 * 1000);
  cut.setUTCMonth(cut.getUTCMonth() - m);
  const cutS = cut.toISOString().slice(0, 10);
  const [files] = await getStorage().bucket().getFiles({ prefix: 'fb/' });
  let n = 0;
  for (const f of files) {
    const d = (f.name.split('/')[1] || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < cutS) { await f.delete().catch(() => {}); n++; }
  }
  if (n) console.log(`📷 ${m}개월 지난 피드백 사진 ${n}장 지움 (${cutS} 이전)`);
  return n;
}

exports.dailyBackup = onSchedule({ schedule: 'every day 03:00', timeZone: 'Asia/Seoul', memory: '512MiB', timeoutSeconds: 300 }, async () => { await doBackup('auto'); });

exports.backupOnRequest = onValueWritten({ ref: '/backupReq/{id}', ...DB, memory: '512MiB', timeoutSeconds: 300 }, async (ev) => {
  if (!ev.data.after.exists()) return;
  await doBackup('manual');
  await ev.data.after.ref.remove().catch(() => {});
});

/* ══ 월말 리포트 총평 초안 (AI) — 12-29 ══
 * 원장님: "선생님 코멘트 모아서 정리해 주면 안 되나 → 모아만 주니 말들이 연결이 안 된다"
 * 선생님이 한 달 동안 쓴 코멘트를 받아 총평 한 편으로 엮는다. 직원(선생님·원장)만 부를 수 있음.
 * 아이 이름은 바깥(Anthropic)으로 내보내지 않는다: 보내기 전에 ○○ 로 바꾸고, 받은 글에서 다시 이름으로 돌린다.
 * 열쇠: firebase functions:secrets:set ANTHROPIC_API_KEY
 */
const { defineSecret } = require('firebase-functions/params');
const Anthropic = require('@anthropic-ai/sdk');
const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');

const RP_AI_SYSTEM = `학원 선생님이 학부모에게 보내는 월말 리포트의 "선생님 총평"을 대신 엮어 주는 일입니다.

읽는 사람은 그 아이의 학부모입니다. 리포트 위쪽에는 수업 횟수, 과제 완료 횟수, 수업 태도 별점, 테스트 평균 같은 숫자가 이미 표로 나와 있어서, 총평에서 그 숫자를 다시 읊으면 같은 말을 두 번 읽게 됩니다. 총평은 숫자 뒤에 있는 그 아이의 한 달 모습을 말로 전하는 자리입니다.

재료는 선생님이 한 달 동안 수업 날마다 직접 적어 둔 코멘트입니다. 날마다 따로 쓴 글이라 말투가 가볍고 서로 이어지지 않으니, 겹치는 말은 하나로 모으고 흐름이 이어지는 한 편의 글로 엮어 주세요. 흐름은 이달에 좋았던 모습, 달라지거나 눈에 띈 점, 가정에서 함께 챙기면 좋을 점, 다음 달에 선생님이 살필 것 순서가 자연스럽습니다. 재료에 없는 갈래는 억지로 만들지 말고 건너뛰세요.

지켜야 할 것:
- 재료에 적힌 내용만 씁니다. 재료에 없는 일화, 성격 묘사, 점수, 가정 사정은 지어내지 않습니다. 학부모는 자기 아이를 잘 알기 때문에 지어낸 한 줄이 리포트 전체의 믿음을 깎습니다.
- 재료가 적으면 글도 짧게 씁니다. 두세 문장이어도 괜찮습니다.
- 문장 끝은 "-습니다"체로 맞춥니다. 선생님이 직접 쓴 듯 담백하게, 꾸미는 말과 감탄, 광고 같은 표현 없이 씁니다.
- 아쉬운 점은 숨기지 않되, 학부모가 읽고 무엇을 도우면 되는지 알 수 있게 씁니다.
- 아이를 부를 때는 받은 표기 그대로 "○○"라고 씁니다. 조사는 받침이 없는 이름에 맞춰 붙이지 말고 "○○ 학생은"처럼 뒤에 "학생"을 붙여 씁니다.
- 전체 450자 안쪽, 문단 나눔 없이 한 문단입니다.
- 총평 글만 내놓습니다. 제목, 머리말, 따옴표, 목록 기호, 이모지, 설명은 붙이지 않습니다.

"이 선생님이 전에 쓴 총평"이 함께 오면 말투와 길이를 맞추는 데만 참고하고, 그 안의 내용이나 문장을 옮겨 쓰지는 않습니다.`;

exports.rpAiDraft = onCall({ secrets: [ANTHROPIC_API_KEY], timeoutSeconds: 120 }, async (req) => {
  const uid = req.auth && req.auth.uid;
  if (!uid) throw new HttpsError('unauthenticated', '로그인이 필요해요');
  const role = (await getDatabase().ref('staff/' + uid).once('value')).val();
  if (!role) throw new HttpsError('permission-denied', '선생님 계정만 쓸 수 있어요');

  const d = req.data || {};
  const name = String(d.name || '').trim().slice(0, 20);
  // 이름 가리기: 성+이름, 이름만(두 글자 이상) 모두 ○○ 로
  const given = name.length >= 3 ? name.slice(1) : '';
  const hide = (t) => { let s = String(t || ''); if (name) s = s.split(name).join('○○'); if (given.length >= 2) s = s.split(given).join('○○'); return s; };
  const clip = (arr, n, len) => (Array.isArray(arr) ? arr : []).slice(0, n).map(x => hide(x).trim().slice(0, len)).filter(Boolean);

  const notes = clip(d.notes, 80, 220), home = clip(d.home, 8, 80), facts = clip(d.facts, 12, 120), samples = clip(d.samples, 2, 700);
  if (!notes.length) throw new HttpsError('failed-precondition', '이달에 쓴 코멘트가 없어 엮을 수 없어요');
  const subj = d.acad === 'eng' ? '영어' : '국어', M = +String(d.ym || '').slice(5) || 0;

  const parts = [`과목: ${subj}${M ? ` · ${M}월` : ''}`, '', '[선생님이 이달 수업 날마다 적은 코멘트]', ...notes.map(x => '- ' + x)];
  if (home.length) parts.push('', '[가정에서 챙길 것으로 고른 말]', ...home.map(x => '- ' + x));
  if (facts.length) parts.push('', '[참고: 리포트 위쪽 표에 이미 나오는 내용 — 흐름을 잡는 데만 쓰고 숫자는 옮기지 않기]', ...facts.map(x => '- ' + x));
  if (samples.length) parts.push('', '[이 선생님이 전에 쓴 총평 — 말투·길이 참고용]', ...samples.map(x => '- ' + x));

  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY.value() });
  let res;
  try {
    res = await client.beta.messages.create({
      model: 'claude-opus-5-6',
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: RP_AI_SYSTEM,
      messages: [{ role: 'user', content: parts.join('\n') }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new HttpsError('failed-precondition', 'AI 열쇠가 맞지 않아요. 원장님께 알려 주세요');
    if (e instanceof Anthropic.RateLimitError) throw new HttpsError('resource-exhausted', '잠시 뒤에 다시 눌러 주세요');
    if (e instanceof Anthropic.APIError) { console.error('rpAiDraft', e.status, e.message); throw new HttpsError('internal', 'AI가 답하지 못했어요 (' + e.status + ')'); }
    throw e;
  }
  if (res.stop_reason === 'refusal') throw new HttpsError('internal', 'AI가 이 글은 엮지 못했어요. 직접 적어 주세요');
  let text = res.content.filter(b => b.type === 'text').map(b => b.text).join('').replace(/\s+/g, ' ').trim();
  if (!text) throw new HttpsError('internal', 'AI가 빈 글을 돌려줬어요. 다시 눌러 주세요');
  // 이름 되돌리기: "○○ 학생" → 이름(성 빼고), 이름이 없으면 "이 학생"
  const call = given || name;
  text = call ? text.split('○○ 학생').join(call).split('○○').join(call) : text.split('○○ 학생').join('이 학생').split('○○').join('이 학생');
  console.log('rpAiDraft usage', JSON.stringify({ in: res.usage.input_tokens, out: res.usage.output_tokens, model: res.model }));
  return { text: text.slice(0, 700), usage: { in: res.usage.input_tokens, out: res.usage.output_tokens } };
});
