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
