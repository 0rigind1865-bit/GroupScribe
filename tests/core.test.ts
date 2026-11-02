// 核心邏輯自我檢查：npm test
// 涵蓋三段會壞的邏輯：txt 匯入解析、低資訊過濾、時間加權排序（驗收標準的關鍵路徑）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLineExport, inExtractWindow } from '../src/core/importer';
import { AI_EDITOR, fmtDate, isRevised, needsReview } from '../src/core/date';
import { isLowInfo, mimeOfKind, DM_ASK_RE } from '../src/core/ingest';
import { lineConnector } from '../src/connectors/line';
import { rankHits } from '../src/core/query';
import { parseOps, dropDupes, CONFIRM_RE, type RefMaps, type ParsedOp } from '../src/core/extract';
import {
  monthGrid,
  addDays,
  weekDays,
  agendaRange,
  parseHour,
  hourRange,
  splitTimed,
} from '../src/core/grid';

const SAMPLE = `[LINE] 工作群的聊天記錄
儲存日期：2026/07/10 12:00

2026/07/01（三）
上午9:30\t阿華\t早安
下午5:02\t阿華\t報價出來了
含稅 48000
下午5:03\t小明\t[照片]
2026/07/02（四）
14:10\t小明\t收到
`;

test('parseLineExport：日期行、上午/下午、24 小時制、多行續行', () => {
  const p = parseLineExport(SAMPLE);
  assert.equal(p.length, 4);
  assert.equal(p[0].at.getHours(), 9);
  assert.equal(p[0].sender, '阿華');
  assert.equal(p[1].text, '報價出來了\n含稅 48000'); // 續行接回上一則
  assert.equal(p[1].at.getHours(), 17); // 下午5點 → 17
  assert.equal(p[3].at.getDate(), 2); // 第二個日期行生效
  assert.equal(p[3].at.getHours(), 14); // 24 小時制
  assert.equal(p[3].sender, '小明');
});

test('待確認 badge：分辨「AI 新抽」與「AI 已更新」，已忽略的不再喊確認', () => {
  // 剛抽出來的：沒有人或 AI 改過
  assert.equal(isRevised({ edited_by: null }), false);
  // AI 依後續對話改過（extract.ts 的 update_* 記 edited_by）
  assert.equal(isRevised({ edited_by: AI_EDITOR }), true);
  // 成員在 LIFF 改過＝人看過了
  assert.equal(isRevised({ edited_by: 'U0123456789abcdef0123456789abcdef' }), false);
  // 把關「忽略→復原」「確認→復原」之後：updated_at 比 created_at 晚很多、又回到待確認，
  // 但沒有 AI 動過——不能標成「AI 已更新」（舊版用時間差推斷，這裡會誤判）
  const restored = { created_at: '2026-07-27T03:00:00Z', updated_at: '2026-07-27T05:00:00Z', needs_confirmation: true, status: 'active', edited_by: null };
  assert.equal(isRevised(restored), false);

  assert.equal(needsReview({ needs_confirmation: true, status: 'open' }), true);
  assert.equal(needsReview({ needs_confirmation: false, status: 'open' }), false);
  // 忽略本身就是人做過的判斷，不該再喊待確認（ignore 只改 status、不清 needs_confirmation）
  assert.equal(needsReview({ needs_confirmation: true, status: 'ignored' }), false);
});

test('mimeOfKind：語音要送 audio/mp4——LINE 回 x-m4a，Gemini 不認', () => {
  assert.equal(mimeOfKind('audio'), 'audio/mp4');
  assert.equal(mimeOfKind('pdf'), 'application/pdf');
  assert.equal(mimeOfKind('image'), 'image/jpeg');
  // gemini.ts 以 mime.startsWith('audio/') 切換到轉寫 prompt，這個前綴不能斷
  assert.ok(mimeOfKind('audio').startsWith('audio/'));
});

test('inExtractWindow：匯入只有近 30 天排隊抽取，更早的當群組理解素材', () => {
  const now = new Date('2026-07-26T00:00:00Z').getTime();
  const d = (iso: string) => new Date(iso);
  assert.equal(inExtractWindow(d('2026-07-25T00:00:00Z'), now), true);
  assert.equal(inExtractWindow(d('2026-06-27T00:00:00Z'), now), true); // 第 29 天，仍在窗內
  assert.equal(inExtractWindow(d('2026-06-25T00:00:00Z'), now), false); // 第 31 天，窗外
  assert.equal(inExtractWindow(d('2025-04-09T00:00:00Z'), now), false);
});

test('isLowInfo：貼圖、短回應過濾，實質內容放行', () => {
  assert.equal(isLowInfo('收到'), true);
  assert.equal(isLowInfo('好的！'), true);
  assert.equal(isLowInfo('[貼圖]'), true);
  assert.equal(isLowInfo(''), true);
  assert.equal(isLowInfo('報價 48000 含稅'), false);
  assert.equal(isLowInfo('好，那就約週五出貨'), false);
});

test('parseOps：合法操作通過、壞操作丟棄不毀整批', () => {
  const refs: RefMaps = {
    msgs: new Map([
      ['M1', 'uuid-m1'],
      ['M2', 'uuid-m2'],
    ]),
    events: new Map([['E1', 'uuid-e1']]),
    tasks: new Map([['T1', 'uuid-t1']]),
    notes: new Map([['N1', 'uuid-n1']]),
  };
  const ops = parseOps(
    {
      operations: [
        { op: 'create_event', title: '中山北路案 到場', date: '2026-10-20', source_refs: ['M1', 'M99'] }, // M99 未知→忽略該 ref
        { op: 'update_event', ref: 'E1', time: '15:00', source_refs: ['M2'] },
        { op: 'create_event', title: '沒日期的事件' }, // 缺 date → 丟棄
        { op: 'create_event', title: '壞日期', date: '10/20' }, // 格式錯 → 丟棄
        { op: 'update_event', ref: 'E9', time: '10:00' }, // 未知 ref → 丟棄
        { op: 'update_event', ref: 'E1' }, // 無更新欄位 → 丟棄
        { op: 'create_task', title: '寄合約給客戶', assignee: '小明', due_date: '2026-07-18' },
        { op: 'create_task', title: '壞期限', due_date: '下週五' }, // 期限格式錯 → 保留但 due=null
        { op: 'update_task', ref: 'T1', due_date: '2026-07-25' },
        { op: 'create_note', kind: 'announcement', title: '到場一律提前 30 分', source_refs: ['M1'] },
        { op: 'create_note', kind: '公告', title: '壞 kind' }, // kind 非枚舉 → 丟棄
        { op: 'create_note', title: '缺 kind' }, // 缺 kind → 丟棄
        { op: 'update_note', ref: 'N1', body: '補充說明' },
        { op: 'update_note', ref: 'N9', body: 'x' }, // 未知 ref → 丟棄
        { op: 'nonsense' }, // 未知操作 → 丟棄
      ],
    },
    refs,
  );
  assert.equal(ops.length, 7);
  assert.deepEqual(ops[0], {
    op: 'create_event',
    title: '中山北路案 到場',
    date: '2026-10-20',
    time: null,
    location: null,
    note: null,
    sourceIds: ['uuid-m1'],
  });
  assert.deepEqual(ops[1], { op: 'update_event', id: 'uuid-e1', time: '15:00', sourceIds: ['uuid-m2'] });
  assert.equal((ops[3] as any).due, null); // 壞期限被清掉、任務本身保留
  assert.deepEqual(ops[4], { op: 'update_task', id: 'uuid-t1', due: '2026-07-25', sourceIds: [] });
  assert.deepEqual(ops[5], {
    op: 'create_note',
    title: '到場一律提前 30 分',
    kind: 'announcement',
    body: null,
    sourceIds: ['uuid-m1'],
  });
  assert.deepEqual(ops[6], { op: 'update_note', id: 'uuid-n1', body: '補充說明', sourceIds: [] });
});

test('parseOps：非預期輸出回空陣列', () => {
  const refs: RefMaps = { msgs: new Map(), events: new Map(), tasks: new Map(), notes: new Map() };
  assert.deepEqual(parseOps(null, refs), []);
  assert.deepEqual(parseOps('文字', refs), []);
  assert.deepEqual(parseOps({ operations: '不是陣列' }, refs), []);
});

test('dropDupes：擋掉重建既有項目與同批自我重複，連日同名排班放行', () => {
  const existing = ['N|獎金發放通知', 'T|留意新進人員阿泉工作狀況', 'E|綠博工作|2026-04-12'];
  const ev = (title: string, date: string): ParsedOp =>
    ({ op: 'create_event', title, date, time: null, location: null, note: null, sourceIds: [] });
  const ops: ParsedOp[] = [
    { op: 'create_note', title: '獎金發放通知', kind: 'announcement', body: null, sourceIds: [] }, // 既有 → 丟
    { op: 'create_task', title: '留意新進人員阿泉  工作狀況', assignee: null, due: null, note: null, sourceIds: [] }, // 空白差異也算同一件 → 丟
    ev('綠博工作', '2026-04-12'), // 既有同日 → 丟
    ev('綠博工作', '2026-04-13'), // 連日排班 → 放行
    ev('新竹願景館 演出', '2026-08-20'),
    ev('新竹願景館 演出', '2026-08-20'), // 同批重複 → 丟
    { op: 'update_note', id: 'uuid-n1', body: '補充', sourceIds: [] }, // update 不受影響
  ];
  const kept = dropDupes(ops, existing);
  assert.deepEqual(
    kept.map((o) => ('title' in o ? o.title : o.op)),
    ['綠博工作', '新竹願景館 演出', 'update_note'],
  );
});

test('dropDupes：模糊重複——標點差異、標題包含、同日才算；短標題不比', () => {
  const existing = ['T|阿泉簽文件並搬進宿舍', 'N|獎金發放通知', 'E|怪手進場|2026-09-01', 'T|開會'];
  const task = (title: string): ParsedOp => ({ op: 'create_task', title, assignee: null, due: null, note: null, sourceIds: [] });
  const ev = (title: string, date: string): ParsedOp =>
    ({ op: 'create_event', title, date, time: null, location: null, note: null, sourceIds: [] });
  const ops: ParsedOp[] = [
    task('阿泉簽文件'), // 被既有標題包含 → 丟
    { op: 'create_note', title: '獎金發放通知（10 月）', kind: 'announcement', body: null, sourceIds: [] }, // 括號只是標點 → 丟
    ev('協民段 怪手進場', '2026-09-01'), // 同日、包含 → 丟
    ev('協民段 怪手進場', '2026-09-02'), // 不同日 → 放行
    task('開會前準備資料'), // 既有「開會」太短，不拿來比 → 放行
  ];
  assert.deepEqual(
    dropDupes(ops, existing).map((o) => ('title' in o ? o.title : o.op)),
    ['協民段 怪手進場', '開會前準備資料'],
  );
});

test('CONFIRM_RE：口語同意詞放行，其他短句不算拍板', () => {
  for (const t of ['好', '好啊', '好呀！', '嗯好', '嗯嗯 可以啊', 'OK的', 'ok', '行', '沒問題~', '好的好的', '收到。'])
    assert.ok(CONFIRM_RE.test(t), t);
  for (const t of ['好累', '謝謝', '好像不行', '辛苦了', '可以嗎', '好的嗎', '成本太高'])
    assert.ok(!CONFIRM_RE.test(t), t);
});

test('monthGrid：月首偏移、天數、補位', () => {
  // 2026-10：10/1 是週四 → 前面補 4 格；31 天 → 35 格恰好 5 週
  const oct = monthGrid(2026, 10);
  assert.equal(oct.length, 5);
  assert.equal(oct[0][3], null);
  assert.deepEqual(oct[0][4], { day: 1, iso: '2026-10-01' });
  assert.deepEqual(oct[4][6], { day: 31, iso: '2026-10-31' });
  // 2026-02：2/1 是週日、28 天 → 4 週整、無補位
  const feb = monthGrid(2026, 2);
  assert.equal(feb.length, 4);
  assert.deepEqual(feb[0][0], { day: 1, iso: '2026-02-01' });
  assert.deepEqual(feb[3][6], { day: 28, iso: '2026-02-28' });
});

test('addDays：跨月、跨年、UTC 無時區偏移', () => {
  assert.equal(addDays('2026-07-17', 1), '2026-07-18');
  assert.equal(addDays('2026-07-31', 1), '2026-08-01'); // 跨月
  assert.equal(addDays('2026-07-01', -1), '2026-06-30');
  assert.equal(addDays('2026-12-31', 7), '2027-01-07'); // 跨年
  assert.equal(addDays('2026-07-17', -7), '2026-07-10');
});

test('weekDays：週日起、含指定日、跨月不補 null', () => {
  // 2026-07-17 是週五 → 該週日 7/12 起
  const w = weekDays('2026-07-17');
  assert.equal(w.length, 7);
  assert.deepEqual(w, ['2026-07-12', '2026-07-13', '2026-07-14', '2026-07-15', '2026-07-16', '2026-07-17', '2026-07-18']);
  // 跨月週：2026-08-01 是週六 → 該週日 7/26 起，橫跨 7 月與 8 月
  assert.deepEqual(weekDays('2026-08-01'), [
    '2026-07-26', '2026-07-27', '2026-07-28', '2026-07-29', '2026-07-30', '2026-07-31', '2026-08-01',
  ]);
});

test('agendaRange：未來向範圍、all 無上界', () => {
  assert.deepEqual(agendaRange('30d', '2026-07-17'), ['2026-07-17', '2026-08-16']);
  assert.deepEqual(agendaRange('90d', '2026-07-17'), ['2026-07-17', '2026-10-15']);
  assert.deepEqual(agendaRange('1y', '2026-07-17'), ['2026-07-17', '2027-07-17']);
  assert.deepEqual(agendaRange('all', '2026-07-17'), ['2026-07-17', null]);
});

test('parseHour：容忍 HH:MM 與 HH:MM:SS', () => {
  assert.equal(parseHour('14:30:00'), 14);
  assert.equal(parseHour('09:00'), 9);
  assert.equal(parseHour('00:15'), 0);
});

test('hourRange：聚焦有事件時段、撐最小窗、空回 null', () => {
  assert.equal(hourRange([]), null);
  assert.deepEqual(hourRange([9, 14]), [8, 16]); // 9-1 .. 14+1+1
  const r = hourRange([10]); // 單事件撐最小窗 6
  assert.equal(r![1] - r![0], 6);
  const [lo, hi] = hourRange([23])!;
  assert.ok(lo >= 0 && hi <= 24); // clamp
});

test('splitTimed：依 start_time 是否 null 分兩堆', () => {
  const evs = [
    { start_time: '14:00', id: 'a' },
    { start_time: null, id: 'b' },
    { start_time: '09:30', id: 'c' },
  ];
  const { timed, undated } = splitTimed(evs);
  assert.deepEqual(timed.map((e) => e.id), ['a', 'c']);
  assert.deepEqual(undated.map((e) => e.id), ['b']);
});

test('rankHits：最新狀態型問題偏重新資訊，一般問題照相似度', () => {
  const now = Date.UTC(2026, 6, 10);
  const day = 86_400_000;
  const hits = [
    { similarity: 0.95, created_at: new Date(now - 10 * day).toISOString(), chunk_text: '舊報價 52000' },
    { similarity: 0.7, created_at: new Date(now - 1 * day).toISOString(), chunk_text: '新報價 48000' },
  ];
  assert.match(rankHits(hits, '最新報價多少', now)[0].chunk_text, /48000/);
  assert.match(rankHits(hits, '當初的合約條件', now)[0].chunk_text, /52000/);
});

test('fmtDate：期限一律 M/D（週X），跨年才補年份', () => {
  // 三個頁面曾經三種寫法（2026-08-13 / 8/13（週四）/ 08/13），統一由這支產生
  assert.equal(fmtDate('2026-08-13', '2026-07-31'), '8/13（週四）');
  assert.equal(fmtDate('2027-01-05', '2026-07-31'), '2027 1/5（週二）');
});

test('個人筆記（G8）：1:1 事件轉成 dm:<userId> 群，問句才回答', () => {
  const src = { type: 'user', userId: 'U1' };
  const evs = lineConnector.parseEvents({
    events: [
      { type: 'follow', source: src, replyToken: 'r1' },
      { type: 'message', source: src, replyToken: 'r2', timestamp: 0, message: { id: 'm1', type: 'text', text: '明天 9 點看場地' } },
      { type: 'unfollow', source: src },
      { type: 'message', source: { type: 'room', roomId: 'R1', userId: 'U2' }, timestamp: 0, message: { id: 'm2', type: 'text', text: 'x' } },
    ],
  });
  assert.deepEqual(evs.map((e) => e.kind), ['follow', 'message', 'leave']); // room 不服務
  assert.equal((evs[1] as any).message.groupId, 'dm:U1');
  assert.equal((evs[2] as any).groupId, 'dm:U1');
  for (const q of ['上次報價多少？', '車號是?', '查 車號', '找一下合約']) assert.ok(DM_ASK_RE.test(q), q);
  for (const t of ['明天 9 點看場地', '報價 48000', '我要查一下再說']) assert.ok(!DM_ASK_RE.test(t), t);
});

// ── G7 進群告知：三段、明寫由認領公司管理且可匯出、整段不過長 ──
import { DEFAULT_NOTICE, withLiffEntry } from '../src/core/ingest';

test('進群告知：含入口與法務連結的完整輸出 ≤ 400 字，且講明「管理」「匯出」', () => {
  const saved = { liff: process.env.LIFF_ID, base: process.env.APP_BASE_URL };
  process.env.LIFF_ID = '2001234567-AbCdEfGh';
  process.env.APP_BASE_URL = 'https://example-nas.tailnet-1234.ts.net/';
  try {
    const out = withLiffEntry(DEFAULT_NOTICE);
    assert.ok([...out].length <= 400, `目前 ${[...out].length} 字`);
    assert.match(out, /管理/);
    assert.match(out, /匯出/);
    assert.match(out, /liff\.line\.me/);
    assert.match(out, /\/privacy/);
    assert.doesNotMatch(out, /符合\s*LINE/); // 商業計劃 K1：對外不宣稱合規
  } finally {
    process.env.LIFF_ID = saved.liff;
    process.env.APP_BASE_URL = saved.base;
    if (saved.liff === undefined) delete process.env.LIFF_ID;
    if (saved.base === undefined) delete process.env.APP_BASE_URL;
  }
});

// ── A8 停權：查詢出錯視為沒停權 ──
import { isSuspended } from '../src/core/quota';

test('isSuspended：suspended 擋、active 放、查詢出錯（欄位還沒建）視為 active', () => {
  assert.equal(isSuspended({ status: 'suspended' }, null), true);
  assert.equal(isSuspended({ status: 'active' }, null), false);
  assert.equal(isSuspended(null, null), false);
  assert.equal(isSuspended({ status: 'suspended' }, { code: '42703' }), false);
});

// ── 群組綁定碼：只在後台看得到，取代群內認領連結 ──
import { bindCode, bindCodeOrg, parseBindCode } from '../src/core/liff';

test('綁定碼：認得出哪家公司、上一小時還有效、再早就失效；群訊息格式', () => {
  process.env.SESSION_SECRET ??= 'test-secret';
  const now = Date.UTC(2026, 9, 28, 3, 30);
  const c = bindCode('org-a', now);
  assert.match(c, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.notEqual(c, bindCode('org-b', now));
  assert.equal(bindCodeOrg(c, ['org-b', 'org-a'], now), 'org-a');
  assert.equal(bindCodeOrg(c, ['org-a'], now + 3_600_000), 'org-a'); // 下一小時仍收
  assert.equal(bindCodeOrg(c, ['org-a'], now + 2 * 3_600_000), null); // 再晚就過期
  assert.equal(bindCodeOrg(c, ['org-b'], now), null);

  assert.equal(parseBindCode(`綁定群記 ${c}`), c);
  assert.equal(parseBindCode(`@群記 ${c.toLowerCase()}`), c);
  assert.equal(parseBindCode(c), c);
  for (const t of ['明天 9 點看場地', `請看 ${c} 這組`, 'ABC', undefined]) assert.equal(parseBindCode(t), null, String(t));
});

// ── 加好友提示：只有 LINE 明確回 404 才算沒加；LINE 故障時不該一直嘮叨 ──
import { isBotFriend } from '../src/core/liff';
test('isBotFriend：404＝沒加，其他失敗當有加，有加的會記住', async () => {
  const realFetch = globalThis.fetch;
  const realToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  process.env.LINE_CHANNEL_ACCESS_TOKEN = 't';
  let status = 404;
  let calls = 0;
  globalThis.fetch = (async () => (calls++, new Response(null, { status }))) as typeof fetch;
  try {
    assert.equal(await isBotFriend('U1'), false);
    status = 500;
    assert.equal(await isBotFriend('U1'), true); // 故障不提示，也不記住
    status = 200;
    assert.equal(await isBotFriend('U1'), true);
    calls = 0;
    status = 404;
    assert.equal(await isBotFriend('U1'), true); // 記住了，不再打 API
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
    if (realToken === undefined) delete process.env.LINE_CHANNEL_ACCESS_TOKEN;
    else process.env.LINE_CHANNEL_ACCESS_TOKEN = realToken;
  }
});
