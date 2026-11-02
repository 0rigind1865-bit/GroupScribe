// 報帳（X1）：AI 讀出的收據欄位正規化
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAmount, parseDate, parseReceipt } from '../src/expense/receipt';

test('parseAmount：去逗號與單位；0、負數、亂字 → null', () => {
  assert.equal(parseAmount('1,280元'), 1280);
  assert.equal(parseAmount('NT$ 350'), 350);
  assert.equal(parseAmount(99.6), 100);
  assert.equal(parseAmount(0), null);
  assert.equal(parseAmount('-50'), null);
  assert.equal(parseAmount('約三百'), null);
  assert.equal(parseAmount(null), null);
});

test('parseDate：西元、斜線、民國年；壞日期 → null', () => {
  assert.equal(parseDate('2026-09-25'), '2026-09-25');
  assert.equal(parseDate('2026/9/5'), '2026-09-05');
  assert.equal(parseDate('113/09/25'), '2024-09-25');
  assert.equal(parseDate('113年9月25日'), '2024-09-25');
  assert.equal(parseDate('2026-02-30'), null);
  assert.equal(parseDate('昨天'), null);
});

test('parseReceipt：壞日期用訊息日期、未知分類歸雜支、發票號只收兩碼英文＋八碼數字', () => {
  const r = parseReceipt({ amount: '1,280元', date: '亂寫', vendor: ' 全家 ', category: '加油', invoice_no: 'ab-12345678' }, '2026-09-26');
  assert.deepEqual(r, { amount: 1280, spent_on: '2026-09-26', vendor: '全家', category: '雜支', invoice_no: 'AB12345678' });
  assert.equal(parseReceipt({ amount: 100, invoice_no: '123' }, '2026-09-26')?.invoice_no, '');
  assert.equal(parseReceipt({ amount: 100, category: '餐飲' }, '2026-09-26')?.category, '餐飲');
});

test('parseReceipt：不是收據（null）或金額讀不出來 → null', () => {
  assert.equal(parseReceipt(null, '2026-09-26'), null);
  assert.equal(parseReceipt('收據', '2026-09-26'), null);
  assert.equal(parseReceipt({ amount: 0 }, '2026-09-26'), null);
});

// ── 清單／加總／匯出共用的純邏輯 ──
import { isMonth, nextMonth, sumBy } from '../src/expense/query';
import { receiptReply } from '../src/expense/record';

test('月份：格式檢查與跨年', () => {
  assert.ok(isMonth('2026-09'));
  assert.ok(!isMonth('2026-13'));
  assert.ok(!isMonth(undefined));
  assert.equal(nextMonth('2026-12'), '2027-01');
  assert.equal(nextMonth('2026-09'), '2026-10');
});

test('sumBy：依 key 加總，金額大的先，空 key 歸「（未填）」', () => {
  const rows = [
    { amount: 100, category: '餐飲' },
    { amount: 50, category: '餐飲' },
    { amount: 300, category: '交通' },
    { amount: 20, category: '' },
  ];
  assert.deepEqual(sumBy(rows, (r) => r.category), [
    ['交通', 300, 1],
    ['餐飲', 150, 2],
    ['（未填）', 20, 1],
  ]);
});

test('receiptReply：日期、分類、金額千分位、店家', () => {
  const t = receiptReply({ amount: 1280, spent_on: '2026-09-05', vendor: '全家', category: '餐飲', invoice_no: '' });

test('receiptReply：有連結就附「查看或修改」，沒有就維持原句', () => {
  const r = { amount: 90, spent_on: '2026-09-05', vendor: '', category: '交通', invoice_no: '' };
  assert.match(receiptReply(r, 'https://liff.line.me/X/a/expense'), /查看或修改 👉 https:\/\/liff\.line\.me\/X\/a\/expense$/);
  assert.match(receiptReply(r), /金額不對請跟管理者說$/);
  assert.match(receiptReply(r, null), /金額不對請跟管理者說$/);
});
  assert.match(t, /^🧾 記好了：9\/5 餐飲 \$1,280（全家）/);
  assert.doesNotMatch(receiptReply({ amount: 5, spent_on: '2026-09-05', vendor: '', category: '雜支', invoice_no: '' }), /（/);
});

test('receiptReply：重複的收據說「記過了」，並教他真的另一筆要自己新增', () => {
  const r = { amount: 119, spent_on: '2026-09-27', vendor: '池上', category: '餐飲', invoice_no: '', duplicate: true };
  assert.match(receiptReply(r, 'https://x/a/expense'), /^🧾 這張收據記過了：9\/27 餐飲 \$119（池上），這次不再重複記\n真的是另一筆的話，請在這裡自己新增 👉 https:\/\/x\/a\/expense$/);
  assert.match(receiptReply(r), /請跟管理者說$/);
});

// ── v2 欄位（migration 023）的向後相容寫入 ──
import { isMissingColumn, stripV2, withV2Fallback } from '../src/expense/store';

test('isMissingColumn：Postgres 42703、PostgREST PGRST204、訊息比對；其他錯誤不算', () => {
  assert.ok(isMissingColumn({ code: '42703', message: 'column "pay_method" does not exist' }));
  assert.ok(isMissingColumn({ code: 'PGRST204', message: "Could not find the 'pay_method' column of 'expenses'" }));
  assert.ok(!isMissingColumn({ code: '23505', message: 'duplicate key' }));
  assert.ok(!isMissingColumn(null));
});

test('withV2Fallback：欄位不存在時拿掉 v2 欄位重寫一次；其他錯誤不重試', async () => {
  const seen: object[] = [];
  const r = await withV2Fallback({ amount: 1, pay_method: '現金', lat: 1 }, async (row) => {
    seen.push(row);
    return { error: 'pay_method' in row ? { code: 'PGRST204', message: 'x' } : null };
  });
  assert.equal(r.error, null);
  assert.deepEqual(seen, [{ amount: 1, pay_method: '現金', lat: 1 }, { amount: 1 }]);
  let n = 0;
  await withV2Fallback({ amount: 1 }, async () => (n++, { error: { code: '23505' } }));
  assert.equal(n, 1);
  assert.deepEqual(stripV2({ a: 1, source: 'web', photo_path: 'p' }), { a: 1 });
});

// ── 自訂分類（X2-4）──
import { normalizeCategories } from '../src/expense/categories';

test('normalizeCategories：一行一個、去空白去重、雜支一定在', () => {
  assert.deepEqual(normalizeCategories('交通\n  餐飲 \n交通\n\n'), ['交通', '餐飲', '雜支']);
  assert.deepEqual(normalizeCategories('雜支\n交通'), ['雜支', '交通']); // 自己排的位置要尊重
  assert.deepEqual(normalizeCategories(''), ['雜支']);
  assert.equal(normalizeCategories(Array.from({ length: 30 }, (_, i) => `類${i}`).join('\n')).length, 20);
  assert.equal(normalizeCategories('這是一個超過十個字的分類名稱')[0].length, 10);
});

test('parseReceipt：用公司自訂分類；不在清單裡歸雜支', () => {
  assert.equal(parseReceipt({ amount: 10, category: '機票' }, '2026-09-26', ['機票', '雜支'])?.category, '機票');
  assert.equal(parseReceipt({ amount: 10, category: '餐飲' }, '2026-09-26', ['機票', '雜支'])?.category, '雜支');
});

// ── 員工網頁記一筆（X2-1）＋地點（X2-7）──
import { parseExpenseForm } from '../src/expense/mine';

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const CATS = ['交通', '雜支'];

test('parseExpenseForm：金額或分類不合法 → null', () => {
  assert.equal(parseExpenseForm(form({ amount: '0', category: '交通' }), CATS, '2026-09-26'), null);
  assert.equal(parseExpenseForm(form({ amount: '120', category: '機票' }), CATS, '2026-09-26'), null);
});

test('parseExpenseForm：日期沒填用今天、付款方式白名單、座標要成對且在範圍內', () => {
  const r = parseExpenseForm(form({ amount: '1,200', category: '交通', pay_method: '信用卡', lat: '25.03', lng: '121.56' }), CATS, '2026-09-26');
  assert.equal(r?.amount, 1200);
  assert.equal(r?.spent_on, '2026-09-26');
  assert.equal(r?.pay_method, '代墊');
  assert.deepEqual([r?.lat, r?.lng], [25.03, 121.56]);
  const half = parseExpenseForm(form({ amount: '5', category: '雜支', lat: '25', lng: '' }), CATS, '2026-09-26');
  assert.deepEqual([half?.lat, half?.lng], [null, null]);
  const bad = parseExpenseForm(form({ amount: '5', category: '雜支', lat: '200', lng: '121' }), CATS, '2026-09-26');
  assert.deepEqual([bad?.lat, bad?.lng], [null, null]);
});

// ── 文字／語音記帳（X2-6）：寧可漏記不要誤記 ──
import { parseTextExpense, pickNewProject, pickPlace, pickProject } from '../src/expense/text';
import { EXPENSE_CATEGORIES } from '../src/expense/receipt';

test('parseTextExpense：品項＋金額要中，分類猜得出來', () => {
  assert.deepEqual(parseTextExpense('午餐 120', EXPENSE_CATEGORIES), { item: '午餐', amount: 120, category: '餐飲' });
  assert.deepEqual(parseTextExpense('停車費150元', EXPENSE_CATEGORIES), { item: '停車費', amount: 150, category: '停車過路' });
  assert.deepEqual(parseTextExpense('計程車 $350', EXPENSE_CATEGORIES), { item: '計程車', amount: 350, category: '交通' });
  assert.deepEqual(parseTextExpense('膠帶 1,200', EXPENSE_CATEGORIES), { item: '膠帶', amount: 1200, category: '材料耗材' });
  assert.equal(parseTextExpense('郵資 8元', EXPENSE_CATEGORIES)?.category, '雜支'); // 看不出分類但寫了「元」：記、歸雜支
  assert.equal(parseTextExpense('午餐120', EXPENSE_CATEGORIES)?.amount, 120); // 沒空格也行：品項認得
  assert.equal(parseTextExpense('測試 $456', EXPENSE_CATEGORIES)?.amount, 456); // 看不出分類但寫了 $：記
});

test('parseTextExpense：不是花費的句子不能中', () => {
  for (const t of ['明天 3 點開會', '明天 3', '會議室 3', '開會 2 點', '第 3', '上次報價多少？', '分機 123', '3 個人', '好', '120', '週五 10', '電話 0912345678 請回電', '測試456', '測試 456', '房號 305', '明天早上13.到現場'])
    assert.equal(parseTextExpense(t, EXPENSE_CATEGORIES), null, t);
});

test('parseTextExpense：單價×數量', () => {
  assert.deepEqual(parseTextExpense('樹下部小吃 蝦仁炒飯 16個80元', EXPENSE_CATEGORIES), { item: '樹下部小吃 蝦仁炒飯 16個', amount: 80, category: '餐飲', alt: { item: '樹下部小吃 蝦仁炒飯 80×16', amount: 1280, category: '餐飲' } }); // 單價或總價都說得通 → 帶 alt 讓 AI 挑
  assert.equal(parseTextExpense('便當 數量X20 單價110', EXPENSE_CATEGORIES)?.amount, 2200);
  assert.equal(parseTextExpense('便當 單價 110 數量 x20', EXPENSE_CATEGORIES)?.amount, 2200);
  // 2026-09-29 實際傳的句子
  assert.deepEqual(parseTextExpense('林口體育館 便當 中午 110元  20個', EXPENSE_CATEGORIES), { item: '林口體育館 便當 中午 110×20', amount: 2200, category: '餐飲' });
  assert.equal(parseTextExpense('林口體育館 便當 晚餐 110元  19個', EXPENSE_CATEGORIES)?.amount, 2090);
  assert.equal(parseTextExpense('林口體育館 飲料中午 21個 忘記多少錢有發票', EXPENSE_CATEGORIES), null); // 沒寫錢：不記
  assert.equal(parseTextExpense('便當 110元×20', EXPENSE_CATEGORIES)?.amount, 2200);
  assert.equal(parseTextExpense('便當 20個 每個110元', EXPENSE_CATEGORIES)?.amount, 2200);
  assert.deepEqual(parseTextExpense('咖啡 2杯 120元', EXPENSE_CATEGORIES), { item: '咖啡 2杯', amount: 120, category: '餐飲', alt: { item: '咖啡 120×2', amount: 240, category: '餐飲' } }); // 數量在前：預設總價，另帶 alt
  assert.equal(parseTextExpense('便當 110元 20個 共2200元', EXPENSE_CATEGORIES), null); // 兩個金額：看不懂就不記
  assert.equal(parseTextExpense('3 個人', EXPENSE_CATEGORIES), null);
  assert.equal(parseTextExpense('便當 20個', EXPENSE_CATEGORIES), null); // 沒寫錢
});

test('pickNewProject：聽得懂「新增 XX 專案」的各種講法，剩下的句子留著記帳', () => {
  assert.deepEqual(pickNewProject('新增林口體育館專案'), { name: '林口體育館', rest: '' });
  assert.deepEqual(pickNewProject('新增 K SPARK 專案'), { name: 'K SPARK', rest: '' });
  assert.deepEqual(pickNewProject('新增 2026跨年 專案'), { name: '2026跨年', rest: '' });
  assert.deepEqual(pickNewProject('幫我新增一個林口體育館的專案，便當 110 元'), { name: '林口體育館', rest: '便當 110 元' });
  assert.deepEqual(pickNewProject('建立一個叫大巨蛋的專案'), { name: '大巨蛋', rest: '' });
  assert.deepEqual(pickNewProject('便當 110元 新增林口專案'), { name: '林口', rest: '便當 110元' });
  assert.deepEqual(pickNewProject('新增林口專案然後便當110元'), { name: '林口', rest: '便當110元' });
  assert.deepEqual(pickNewProject('新增專案 台北小巨蛋'), { name: '台北小巨蛋', rest: '' });
  assert.deepEqual(pickNewProject('新增專案叫林口，午餐 120'), { name: '林口', rest: '午餐 120' });
});

test('pickNewProject：沒講名字、或不是要開專案 → null', () => {
  for (const t of ['新增專案', '新增一個專案', '新增新專案', '新增一個新的專案', '新增一筆便當到林口專案', '新增一筆便當110元林口專案', '要新增報價單給林口專案', '林口專案 便當 110元', '午餐 120', '新增專案便當110元']) {
    assert.equal(pickNewProject(t), null, t);
  }
});

test('receiptReply：新增專案——只開專案回一句，順便記帳就標「已新增專案」', () => {
  assert.equal(receiptReply({ amount: 0, spent_on: '', vendor: '', category: '', invoice_no: '', project: '林口', new_project: true }), '📁 已新增專案：林口\n之後記帳講到這個名字，就會自動歸到這個專案');
  assert.match(receiptReply({ amount: 110, spent_on: '2026-10-19', vendor: '便當', category: '餐飲', invoice_no: '', project: '林口', new_project: true }), /^🧾 記好了：10\/19 餐飲 \$110（便當）\n📁 已新增專案：林口\n/);
});

test('pickProject：只認已有的專案，多個取最長', () => {
  assert.equal(pickProject('林口體育館 便當 中午 110元 20個', ['林口體育館', '台北小巨蛋']), '林口體育館');
  assert.equal(pickProject('林口體育館 便當 110元 20個', ['林口', '林口體育館']), '林口體育館');
  assert.equal(pickProject('全家 咖啡 50元', ['林口體育館']), ''); // 沒建過的不猜
  assert.equal(pickProject('A 便當 110元', ['A']), ''); // 一個字太容易誤中
});

test('pickPlace：第一個詞不是花費、不是時間才當地點', () => {
  const item = (t: string) => parseTextExpense(t, EXPENSE_CATEGORIES)!.item;
  assert.equal(pickPlace(item('林口體育館 便當 中午 110元  20個'), EXPENSE_CATEGORIES), '林口體育館');
  assert.equal(pickPlace(item('全家 咖啡 50元'), EXPENSE_CATEGORIES), '全家');
  for (const t of ['午餐 120', '郵資 8元', '咖啡 2杯 120元', '便當 110元×20', '中午 便當 110元', '椅子 500元 3張', '午餐 便當 120'])
    assert.equal(pickPlace(item(t), EXPENSE_CATEGORIES), '', t);
});

test('parseTextExpense：公司自訂分類——品項等於分類名就直接用', () => {
  assert.equal(parseTextExpense('機票 5000', ['機票', '雜支'])?.category, '機票');
  assert.equal(parseTextExpense('午餐 120', ['機票', '雜支'])?.category, '雜支'); // 公司沒有「餐飲」這類
});

// ── 電子發票 QR 解析（從 Snaptab 搬來，尚未接掃描）──
import { parseInvoiceCodes, rocDateToISO } from '../src/expense/invoice';

// 左碼：字軌 10＋民國日期 7＋隨機碼 4＋銷售額 8（16 進位）＋總計 8（16 進位）＋買方 8＋賣方 8＋驗證 24 ＝ 77 字
const head = 'AB12345678' + '1150926' + '1234' + '00000064' + '00000069' + '00000000' + '12345678' + 'x'.repeat(24);

test('發票 QR：左碼取號碼、日期、含稅總額與品項（數量 >1 標 ×n）', () => {
  const d = parseInvoiceCodes({ data: `${head}:**********:2:2:1:咖啡:1:50:麵包:2:25` });
  assert.equal(d?.invoiceNo, 'AB12345678');
  assert.equal(d?.rocDate, '1150926');
  assert.equal(d?.total, 105);
  assert.deepEqual(d?.items, ['咖啡', '麵包×2']);
  assert.equal(d?.complete, true);
  assert.equal(rocDateToISO('1150926'), '2026/09/26');
});

test('發票 QR：品項接續到右碼；不是發票左碼 → null', () => {
  const d = parseInvoiceCodes({ data: `${head}:**********:2:3:1:咖啡:1:50` }, { data: '**:麵包:2:25' });
  assert.deepEqual(d?.items, ['咖啡', '麵包×2']);
  assert.equal(d?.complete, false); // 整張 3 項、只拿到 2 項
  assert.equal(parseInvoiceCodes({ data: 'https://example.com' }), null);
});

// ── Snaptab 全功能移植：計算機、AI 分類 ──
import { evaluate, tap } from '../src/expense/calc';
import { classifyNote } from '../src/expense/classify';

test('計算機 evaluate：先乘除後加減、除以 0 忽略、結尾運算子略過、四捨五入兩位', () => {
  assert.equal(evaluate('120+35×2'), 190);
  assert.equal(evaluate('100÷0+5'), 105);
  assert.equal(evaluate('120+'), 120);
  assert.equal(evaluate('10÷3'), 3.33);
  assert.equal(evaluate(''), 0);
});

test('計算機 tap：不能用運算子開頭、連按換掉、前導 0 被取代、= 換成結果、最長 18 字', () => {
  assert.equal(tap('', '+'), '');
  assert.equal(tap('12+', '×'), '12×');
  assert.equal(tap('0', '5'), '5');
  assert.equal(tap('12+0', '7'), '12+7');
  assert.equal(tap('12+3', '='), '15');
  assert.equal(tap('123', 'del'), '12');
  assert.equal(tap('1'.repeat(18), '2'), '1'.repeat(18));
});

test('AI 分類：預設分類靠概念、自訂分類靠名稱、看不出來回 null', () => {
  const cats = ['交通', '餐飲', '住宿', '停車過路', '材料耗材', '雜支'];
  assert.equal(classifyNote('工班便當 12 個', cats), '餐飲');
  assert.equal(classifyNote('中油加滿', cats), '交通');
  assert.equal(classifyNote('國道過路費', cats), '停車過路');
  assert.equal(classifyNote('買螺絲跟膠帶', cats), '材料耗材');
  assert.equal(classifyNote('機票 台北高雄', ['機票', '雜支']), '機票');
  assert.equal(classifyNote('今天天氣很好', cats), null);
});

// ── 離線暫存（瀏覽器 localStorage 用假的代替）──
import { enqueue, flushOutbox, readOutbox, MAX_PENDING } from '../src/expense/outbox';

test('離線暫存：滿了不收、補送成功才移除、送失敗就停在原處保留順序', async () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  for (let i = 0; i < MAX_PENDING; i++) assert.ok(enqueue({ client_id: `c${i}`, fields: { amount: '1' }, at: i }));
  assert.equal(enqueue({ client_id: 'over', fields: {}, at: 99 }), false);
  let n = 0;
  const left = await flushOutbox(async () => ++n <= 3); // 前 3 筆成功、第 4 筆失敗
  assert.equal(left, MAX_PENDING - 3);
  assert.equal(readOutbox()[0].client_id, 'c3');
  delete (globalThis as any).localStorage;
});

// ── CSV 匯出（員工 App 與後台共用）──
import { toCsv } from '../src/expense/csv';

test('toCsv：新到舊、含時間與付款方式、表尾小計只列 >0 的付款方式、逗號跳脫', () => {
  const base = { kind: 'expense' as const, vendor: '', project: 'A 案', invoice_no: '', place_name: '', reimbursed: false, submitted: true, photo: null, person: '小明' };
  const csv = toCsv(
    [
      { ...base, id: '1', amount: 100, category: '餐飲', note: '便當, 飲料', pay_method: '代墊', spent_on: '2026-09-25', spent_at: '2026-09-25T04:30:00.000Z' },
      { ...base, id: '2', amount: 50, category: '交通', note: '', pay_method: '公司卡', spent_on: '2026-09-26', spent_at: null },
    ],
    { includePerson: true },
  );
  const lines = csv.replace('﻿', '').split('\r\n');
  assert.equal(lines[0], '日期,時間,分類,店家,用途,金額,付款方式,發票號碼,案場,地點,核銷狀態,收支,人'); // 2026-10：「已報帳」改叫「已核銷」（員工端的報帳＝送出申請）
  assert.match(lines[1], /^2026\/09\/26,,交通/); // 新的在前
  assert.match(lines[2], /^2026\/09\/25,12:30,餐飲,,"便當, 飲料",100,代墊/);
  assert.ok(lines.includes('合計,,,,,150'));
  assert.ok(!lines.some((l) => l.startsWith('收入合計')), '沒有收入就不列');
  assert.ok(lines.includes('代墊請款,,,,,100'));
  assert.ok(!lines.some((l) => l.startsWith('現金')));
});

test('isSubmitted：按過申請、或已核銷才算；還沒貼 030（沒這欄）一律算已申請', async () => {
  const { isSubmitted } = await import('../src/expense/items');
  assert.equal(isSubmitted({ submitted_at: null, reimbursed_at: null }), false);
  assert.equal(isSubmitted({ submitted_at: '2026-10-06T01:00:00Z', reimbursed_at: null }), true);
  assert.equal(isSubmitted({ submitted_at: null, reimbursed_at: '2026-10-06T01:00:00Z' }), true);
  assert.equal(isSubmitted({ reimbursed_at: null }), true);
});

test('parseTextExpense：收入——關鍵字在前後、+ 開頭、萬／千單位；沒單位小額不算', () => {
  assert.deepEqual(parseTextExpense('收入 薪水 50000', EXPENSE_CATEGORIES), { item: '薪水', amount: 50000, category: '收入', kind: 'income' });
  assert.deepEqual(parseTextExpense('進帳 3萬', EXPENSE_CATEGORIES), { item: '收入', amount: 30000, category: '收入', kind: 'income' });
  assert.deepEqual(parseTextExpense('+500 退款', EXPENSE_CATEGORIES), { item: '退款', amount: 500, category: '收入', kind: 'income' });
  assert.equal(parseTextExpense('獎金 2,000元 收入', EXPENSE_CATEGORIES)?.kind, 'income');
  assert.equal(parseTextExpense('收到 3 箱貨', EXPENSE_CATEGORIES), null); // 3 沒單位又太小，不是收入
  assert.equal(parseTextExpense('收到', EXPENSE_CATEGORIES), null);
  assert.equal(parseTextExpense('午餐 120', EXPENSE_CATEGORIES)?.kind, undefined); // 支出不帶 kind
});

test('receiptReply：收入用 💰 與「收入」字樣', () => {
  assert.match(receiptReply({ amount: 50000, spent_on: '2026-10-11', vendor: '薪水', category: '收入', invoice_no: '', kind: 'income' }), /^💰 記好了：10\/11 收入 \$50,000（薪水）/);
});

test('toCsv：有收入時加「收入合計」「結餘」，合計只算支出', () => {
  const base = { vendor: '', project: '', invoice_no: '', place_name: '', reimbursed: false, submitted: false, photo: null, person: '', pay_method: '代墊', spent_at: null, note: '' };
  const lines = toCsv(
    [
      { ...base, kind: 'expense', id: '1', amount: 100, category: '餐飲', spent_on: '2026-10-01' },
      { ...base, kind: 'income', id: '2', amount: 1000, category: '收入', spent_on: '2026-10-02' },
    ],
    { includePerson: false },
  ).replace('\ufeff', '').split('\r\n');
  assert.match(lines[1], /,收入$/);
  assert.ok(lines.includes('合計,,,,,100'));
  assert.ok(lines.includes('收入合計,,,,,1000'));
  assert.ok(lines.includes('結餘,,,,,900'));
});

// ── 記帳句子裡的時間／地點：語音講「昨天中午在全家買咖啡」，日期要是昨天、不是記帳當下（2026-10-13）──
import { pickWhen, spentFields } from '../src/expense/text';

test('pickWhen：昨天／前天、月日、時段、幾點半；時間字從句子拿掉', () => {
  const at = new Date('2026-10-13T09:00:00+08:00');
  assert.deepEqual(pickWhen('昨天中午 便當 110元', at), { date: '2026-10-12', time: '12:00', rest: '便當 110元' });
  assert.deepEqual(pickWhen('前天 停車 50', at), { date: '2026-10-11', time: null, rest: '停車 50' });
  assert.deepEqual(pickWhen('10/3 加油 1000元', at), { date: '2026-10-03', time: null, rest: '加油 1000元' });
  assert.deepEqual(pickWhen('下午3點半 咖啡 55', at), { date: null, time: '15:30', rest: '咖啡 55' });
  assert.deepEqual(pickWhen('晚上 晚餐 200', at), { date: null, time: '19:00', rest: '晚餐 200' });
  assert.deepEqual(pickWhen('18:20 計程車 350', at), { date: null, time: '18:20', rest: '計程車 350' });
  assert.deepEqual(pickWhen('午餐 120', at), { date: null, time: null, rest: '午餐 120' });
  assert.deepEqual(pickWhen('便當 110×20', at), { date: null, time: null, rest: '便當 110×20' }); // 乘號不是日期
  assert.equal(pickWhen('13/40 測試', at).date, null); // 不像日期就不動
});

test('spentFields：沒講時間用訊息時間；講了日期沒講時間 → 只有日期；講了時間 → 台北時間轉 ISO', () => {
  const at = new Date('2026-10-13T09:00:00+08:00');
  assert.deepEqual(spentFields(at, null, null), { spent_on: '2026-10-13', spent_at: at.toISOString() });
  assert.deepEqual(spentFields(at, '2026-10-12', null), { spent_on: '2026-10-12', spent_at: null });
  assert.deepEqual(spentFields(at, '2026-10-12', '12:00'), { spent_on: '2026-10-12', spent_at: '2026-10-12T04:00:00.000Z' });
  assert.deepEqual(spentFields(at, null, '15:30'), { spent_on: '2026-10-13', spent_at: '2026-10-13T07:30:00.000Z' });
  assert.deepEqual(spentFields(at, '2026-10-13', null), { spent_on: '2026-10-13', spent_at: at.toISOString() }); // 「今天 便當 100」
});

test('receiptReply：有專案就多一行「📁 專案」，沒有就不加', () => {
  const r = { amount: 110, spent_on: '2026-10-19', vendor: '便當', category: '餐飲', invoice_no: '' };
  assert.equal(receiptReply({ ...r, project: '林口體育館' }, 'https://x'), '🧾 記好了：10/19 餐飲 $110（便當）\n📁 專案：林口體育館\n查看或修改 👉 https://x');
  assert.doesNotMatch(receiptReply({ ...r, project: '' }), /專案/);
});

test('mergeProjects：報帳與群組檔案的案名合成一份，去重、去空白、丟「未分類」、保留順序', async () => {
  const { mergeProjects } = await import('../src/expense/categories');
  assert.deepEqual(mergeProjects(['林口案', ' 新莊 '], [null, '', '未分類', '新莊', '台中展']), ['林口案', '新莊', '台中展']);
  assert.deepEqual(mergeProjects([], []), []);
});

test('projectFromPunches：打卡地點跟專案一字不差才算；有花費時間取那之前最後一次打卡', async () => {
  const { projectFromPunches } = await import('../src/expense/record');
  const p = ['林口體育館', '新莊倉庫案'];
  const punches = [
    { location_name: '公司', punched_at: '2026-10-19T10:00:00Z' }, // 18:00 回公司：不是專案
    { location_name: '新莊倉庫案', punched_at: '2026-10-19T05:00:00Z' }, // 13:00
    { location_name: '林口體育館 ', punched_at: '2026-10-19T00:00:00Z' }, // 08:00
  ];
  assert.equal(projectFromPunches(punches, p, null), '新莊倉庫案'); // 沒時間：當天最後一個專案地點
  assert.equal(projectFromPunches(punches, p, '2026-10-19T04:00:00Z'), '林口體育館'); // 12:00 的便當：早上在林口
  assert.equal(projectFromPunches(punches, p, '2026-10-18T23:00:00Z'), '新莊倉庫案'); // 打卡前就花：退回當天最後一個
  assert.equal(projectFromPunches([{ location_name: '公司', punched_at: '2026-10-19T00:00:00Z' }], p, null), '');
  assert.equal(projectFromPunches([{ location_name: '林口', punched_at: '2026-10-19T00:00:00Z' }], p, null), ''); // 差一個字不算
  assert.equal(projectFromPunches([], p, null), '');
});
