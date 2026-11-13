'use client';

import { useState } from 'react';
import { Icon } from '@/expense/icons';
import type { CategoryItem } from '@/expense/categories';
import { PAY_METHODS } from '@/expense/receipt';
import { fmtHM, fmtMD, fmtMoney, itemTime, type ExpenseItem } from '@/expense/types';
import { Empty } from '@/app/ui/empty';
import { Badge } from '@/app/ui/badge';
import { Lightbox, Sheet } from '@/app/ui/expense/sheet';

// 我的清單（從 Snaptab ListView／EditExpenseModal 搬來）：依專案分組＋小計，組照最新一筆排、組內新到舊。
// 點一列開編輯；公司已核銷的鎖定（多人共用下，改了會讓會計對不上帳）。
// 狀態（2026-10）：記好＝「還沒申請」→ 勾起來按「申請核銷」＝「已申請」→ 公司處理好＝代墊「錢已發還」、公司卡／現金「公司已核銷」。
export const NONE = '\u0000none'; // 「沒選專案」籤的值：不會跟真的專案名撞
type St = 'todo' | 'owed' | 'done' | 'all';
const ST: [St, string][] = [['todo', '還沒申請'], ['owed', '已申請'], ['done', '已核銷'], ['all', '全部']];
/** 收入沒有申請這回事，一直算在「還沒申請」（還能改的那一堆） */
export const stOf = (e: Pick<ExpenseItem, 'submitted' | 'reimbursed'>): Exclude<St, 'all'> => (e.reimbursed ? 'done' : e.submitted ? 'owed' : 'todo');
const PAY_TONE: Record<string, string> = { 代墊: 'bg-amber-100 text-amber-900', 公司卡: 'bg-sky-100 text-sky-900', 現金: 'bg-emerald-100 text-emerald-900' };

export function ListView({
  openId,
  items,
  categories,
  projects,
  proj,
  onProj,
  onToast,
  onChanged,
}: {
  openId?: string;
  items: ExpenseItem[];
  categories: CategoryItem[];
  projects: string[];
  /** 專案篩選（2026-10 設計畫布「我的清單」）：''＝所有專案、NONE＝記的時候沒選專案的；跟「分析」分頁共用 */
  proj: string;
  onProj: (p: string) => void;
  onToast: (m: string) => void;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState<ExpenseItem | null>(() => items.find((e) => e.id === openId) ?? null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  // 狀態籤（2026-11）：已申請、已核銷的混在一起會干擾「現在要處理的」，預設只看還沒申請的
  const [st, setSt] = useState<St>(() => (items.some((e) => stOf(e) === 'todo') ? 'todo' : items.some((e) => stOf(e) === 'owed') ? 'owed' : 'all'));
  const [month, setMonth] = useState('');
  const setProj = onProj;
  const icon = (name: string) => categories.find((c) => c.name === name)?.icon ?? 'tag';

  if (!items.length) return <Empty title="還沒有任何紀錄" hint="到「記一筆」記第一筆，或把收據拍照私訊給群記。" />;

  const names = [...new Set(items.map((e) => e.project).filter(Boolean))].sort();
  const hasNone = items.some((e) => !e.project);
  // 選的專案被改名或刪光了（編輯後）就回到「所有專案」，不會卡在空清單
  const sel = proj === NONE ? (hasNone ? NONE : '') : names.includes(proj) ? proj : '';
  const months = [...new Set(items.map((e) => e.spent_on.slice(0, 7)))].sort().reverse();
  const shown = items.filter((e) => (!sel || (sel === NONE ? !e.project : e.project === sel)) && (!month || e.spent_on.startsWith(month)));
  const view = shown.filter((e) => st === 'all' || stOf(e) === st);
  const sorted = [...view].sort((a, b) => itemTime(b) - itemTime(a));
  const groups = new Map<string, ExpenseItem[]>();
  for (const e of sorted) groups.set(e.project || '沒選專案', [...(groups.get(e.project || '沒選專案') ?? []), e]);
  const draft = view.filter((e) => !e.submitted && e.kind !== 'income'); // 還沒申請：可以勾（收入沒有核銷這回事）
  const pickedRows = draft.filter((e) => picked.has(e.id)); // 只算看得到的：換專案／狀態籤後不會偷送看不到的
  const sum = (rows: ExpenseItem[]) => fmtMoney(rows.reduce((a, r) => a + (r.kind === 'income' ? 0 : r.amount), 0));
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const submit = async () => {
    const fd = new FormData();
    fd.set('action', 'submit');
    pickedRows.forEach((r) => fd.append('id', r.id));
    setSending(true);
    const r = await fetch('/api/liff/expense/mine', { method: 'POST', body: fd })
      .then((x) => x.json())
      .catch(() => ({ ok: false, error: '沒有網路' }));
    setSending(false);
    if (!r.ok) return onToast(`✗ ${r.error ?? '送出失敗'}`);
    onToast(`✓ 已申請核銷 ${r.n} 筆`);
    setPicked(new Set());
    onChanged();
  };
  const chips = [{ v: '', label: '所有專案' }, ...names.map((n) => ({ v: n, label: n })), ...(hasNone ? [{ v: NONE, label: '沒選專案' }] : [])];

  return (
    <div className={`space-y-4 ${pickedRows.length ? 'pb-20' : ''}`}>
      {chips.length > 2 && (
        // data-no-swipe：這排要能橫捲，不能被底部膠囊當成換分頁
        <div role="group" aria-label="專案" data-no-swipe="" className="-mx-4 flex gap-2 overflow-x-auto px-4">
          {chips.map((c) => (
            <button
              key={c.v || 'all'}
              type="button"
              aria-pressed={sel === c.v}
              onClick={() => setProj(c.v)}
              className={`flex min-h-10 max-w-[13rem] flex-none items-center truncate rounded-full border px-3.5 text-[13px] font-bold ${
                sel === c.v ? 'border-transparent bg-gray-900 text-white' : 'border-gray-300 bg-white text-gray-700'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}
      {/* 狀態籤兼小計：每格就是那一類的筆數與金額，不用另外一張摘要卡 */}
      <div role="group" aria-label="狀態" className="grid grid-cols-4 gap-1 rounded-xl bg-gray-100 p-1">
        {ST.map(([v, label]) => {
          const rows = v === 'all' ? shown : shown.filter((e) => stOf(e) === v);
          return (
            <button
              key={v}
              type="button"
              aria-pressed={st === v}
              onClick={() => setSt(v)}
              className={`min-h-12 rounded-lg px-1 text-center text-[13px] font-bold ${st === v ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-600'}`}
            >
              {label}
              <span className="block text-xs font-normal tabular-nums">{rows.length} 筆</span>
              {v !== 'all' && rows.length > 0 && <span className="block text-xs font-normal tabular-nums">${sum(rows)}</span>}
            </button>
          );
        })}
      </div>
      <div className="flex items-center gap-2 text-sm">
        {months.length > 1 && (
          <select className="input py-1.5" aria-label="月份" value={month} onChange={(e) => setMonth(e.target.value)}>
            <option value="">所有月份</option>
            {months.map((m) => (
              <option key={m} value={m}>
                {m.slice(0, 4)} 年 {Number(m.slice(5))} 月
              </option>
            ))}
          </select>
        )}
        {draft.length > 0 && (
          <button type="button" className="btn btn-sm" onClick={() => setPicked(pickedRows.length === draft.length ? new Set() : new Set(draft.map((e) => e.id)))}>
            {pickedRows.length === draft.length ? '全不勾' : '全勾'}
          </button>
        )}
        {/* 帶著上面選的專案去「分析」分頁（同一個 ExpenseApp，專案狀態共用） */}
        <a href="/a/expense?tab=analytics" className="ml-auto inline-flex min-h-11 items-center font-bold text-emerald-800">
          花費分析 →
        </a>
      </div>
      {!view.length && <p className="py-8 text-center text-sm text-gray-500">這裡沒有紀錄</p>}
      {[...groups].map(([name, rows]) => (
        <section key={name}>
          <p className="mb-1.5 flex items-baseline text-sm font-medium text-gray-600">
            <span className="text-base font-semibold text-gray-900">{name}</span>
            <span className="ml-auto tabular-nums">
              {rows.length} 筆・${fmtMoney(rows.reduce((a, r) => a + (r.kind === 'income' ? 0 : r.amount), 0))}
            </span>
          </p>
          <ul className="space-y-2">
            {rows.map((r) => (
              <li key={r.id}>
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setEditing(r)}
                  onKeyDown={(e) => e.key === 'Enter' && setEditing(r)}
                  className={`card flex cursor-pointer items-center gap-3 ${r.reimbursed && st === 'all' ? 'opacity-60' : ''} ${picked.has(r.id) && !r.submitted ? 'ring-2 ring-emerald-600' : ''}`}
                >
                  {/* 還沒申請的才能勾；勾框自成 44px 點擊區，點它不會打開編輯 */}
                  {!r.submitted && r.kind !== 'income' && (
                    <label className="-my-2 -ml-2 grid h-11 w-11 flex-none cursor-pointer place-items-center" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        className="h-5 w-5 accent-emerald-700"
                        checked={picked.has(r.id)}
                        onChange={() => toggle(r.id)}
                        aria-label={`勾選 ${r.category} ${fmtMoney(r.amount)}`}
                      />
                    </label>
                  )}
                  <span className="grid h-10 w-10 flex-none place-items-center rounded-lg bg-gray-100 text-gray-700">
                    <Icon name={icon(r.category)} size={20} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{r.category}</span>
                    {(r.note || r.vendor) && <span className="block truncate text-sm text-gray-600">{r.note || r.vendor}</span>}
                    <span className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-500">
                      <span className={`rounded px-1.5 py-0.5 ${PAY_TONE[r.pay_method] ?? 'bg-gray-100 text-gray-700'}`}>{r.pay_method}</span>
                      <span>
                        {fmtMD(r)} {fmtHM(r)}
                        {r.place_name ? `・${r.place_name}` : ''}
                      </span>
                      {r.photo && (
                        <button
                          type="button"
                          aria-label="看收據照片"
                          className="rounded-md bg-gray-100 px-1.5 py-0.5 text-gray-700"
                          onClick={(e) => {
                            e.stopPropagation();
                            setPhoto(r.photo);
                          }}
                        >
                          <Icon name="image" size={14} />
                        </button>
                      )}
                    </span>
                  </span>
                  <span className="flex flex-none flex-col items-end gap-1">
                    <span className="text-lg font-semibold tabular-nums">{r.kind === 'income' ? '+' : ''}{fmtMoney(r.amount)}</span>
                    {/* 已經用狀態籤篩過，每列再標一次就是雜訊；只有「全部」才標 */}
                    {r.kind === 'income' ? (
                      <Badge tone="ok">收入</Badge>
                    ) : st !== 'all' ? null : r.reimbursed ? (
                      <Badge tone="ok">{r.pay_method === '代墊' ? '錢已發還' : '公司已核銷'}</Badge>
                    ) : r.submitted ? (
                      <Badge tone="neutral">已申請</Badge>
                    ) : (
                      <Badge tone="warn">還沒申請</Badge>
                    )}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {editing && (
        <EditSheet
          item={editing}
          categories={categories}
          projects={projects}
          onToast={onToast}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            onChanged();
          }}
        />
      )}
      {photo && <Lightbox url={photo} onClose={() => setPhoto(null)} />}
      {/* 勾了才浮出；浮在底部膠囊上面（同後台收據的「標成已核銷」） */}
      {pickedRows.length > 0 && (
        <div className="fixed inset-x-3 bottom-24 z-40 mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-gray-200 bg-white py-2.5 pr-2.5 pl-4 shadow-lg">
          <span className="flex-1 text-sm">
            <b>已勾 {pickedRows.length} 筆</b>
            <span className="block text-xs text-gray-500 tabular-nums">${sum(pickedRows)}</span>
          </span>
          <button type="button" className="btn-primary" onClick={submit} disabled={sending}>
            {sending ? '送出中…' : '申請核銷'}
          </button>
        </div>
      )}
    </div>
  );
}

/** ISO → datetime-local 的值（台北時間） */
function toLocalInput(e: ExpenseItem): string {
  if (!e.spent_at) return `${e.spent_on}T12:00`;
  const s = new Date(e.spent_at).toLocaleString('sv', { timeZone: 'Asia/Taipei' }); // 2026-09-26 18:05:00
  return s.slice(0, 16).replace(' ', 'T');
}

function EditSheet({
  item,
  categories,
  projects,
  onToast,
  onClose,
  onDone,
}: {
  item: ExpenseItem;
  categories: CategoryItem[];
  projects: string[];
  onToast: (m: string) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState(String(item.amount));
  const [category, setCategory] = useState(item.category);
  const [project, setProject] = useState(item.project);
  const [pay, setPay] = useState(item.pay_method);
  const [dt, setDt] = useState(toLocalInput(item));
  const [note, setNote] = useState(item.note);
  const [place, setPlace] = useState(item.place_name);
  const [invoiceNo, setInvoiceNo] = useState(item.invoice_no);
  const [removePhoto, setRemovePhoto] = useState(false);
  const [showPhoto, setShowPhoto] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = item.reimbursed;
  const names = categories.map((c) => c.name);

  const send = async (fd: FormData, okMsg: string) => {
    setBusy(true);
    const r = await fetch('/api/liff/expense/mine', { method: 'POST', body: fd })
      .then((x) => x.json())
      .catch(() => ({ ok: false, error: '沒有網路' }));
    setBusy(false);
    if (!r.ok) return onToast(`✗ ${r.error ?? '更新失敗'}`);
    onToast(okMsg);
    onDone();
  };
  const save = () => {
    if (!(Number(amount) > 0)) return onToast('金額要大於 0');
    const at = new Date(`${dt}:00+08:00`); // 輸入的是台北時間
    const fd = new FormData();
    fd.set('id', item.id);
    fd.set('action', 'save');
    Object.entries({ amount, category, project, pay_method: pay, note, place_name: place, invoice_no: invoiceNo, vendor: item.vendor, kind: item.kind }).forEach(([k, v]) => fd.set(k, v));
    if (Number.isFinite(at.getTime())) fd.set('spent_at', at.toISOString());
    if (removePhoto) fd.set('remove_photo', '1');
    send(fd, '✓ 已更新');
  };
  const remove = () => {
    if (!window.confirm('刪除這筆紀錄？刪了就救不回來。')) return;
    const fd = new FormData();
    fd.set('id', item.id);
    fd.set('action', 'delete');
    send(fd, '✓ 已刪除');
  };

  const label = 'mt-3 mb-1 block text-xs text-gray-500';
  return (
    <Sheet title={locked ? '已核銷的紀錄' : '編輯紀錄'} onClose={onClose} action={<button type="button" className="btn btn-sm" onClick={onClose}>取消</button>}>
      {locked && <p className="mb-2 rounded-lg bg-emerald-50 p-2 text-sm text-emerald-900">公司已經核銷這筆{item.pay_method === '代墊' ? '（錢已發還）' : ''}，不能再修改。有問題請找管理者。</p>}
      <fieldset disabled={locked || busy}>
        <label className={label}>金額</label>
        <input className="input w-full tabular-nums" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <label className={label}>分類</label>
        <select className="input w-full" value={category} onChange={(e) => setCategory(e.target.value)}>
          {(names.includes(category) ? names : [category, ...names]).map((c) => (
            <option key={c} value={c}>
              {c}
              {names.includes(c) ? '' : '（已刪）'}
            </option>
          ))}
        </select>
        <label className={label}>專案</label>
        <select className="input w-full" value={project} onChange={(e) => setProject(e.target.value)}>
          {(project && !projects.includes(project) ? [project, ...projects] : projects).map((p) => (
            <option key={p}>{p}</option>
          ))}
          {!project && <option value="">（未填）</option>}
        </select>
        <label className={label}>付款方式</label>
        <div className="flex rounded-lg border border-gray-200 p-0.5 text-sm">
          {PAY_METHODS.map((p) => (
            <button type="button" key={p} onClick={() => setPay(p)} className={`flex-1 rounded-md py-1.5 ${pay === p ? 'bg-emerald-600 text-white' : 'text-gray-600'}`}>
              {p}
            </button>
          ))}
        </div>
        <label className={label}>日期時間</label>
        <input className="input w-full" type="datetime-local" value={dt} onChange={(e) => setDt(e.target.value)} />
        <label className={label}>備註</label>
        <input className="input w-full" value={note} onChange={(e) => setNote(e.target.value)} placeholder="備註（選填）" />
        <label className={label}>地點</label>
        <input className="input w-full" value={place} onChange={(e) => setPlace(e.target.value)} placeholder="地點（選填）" />
        <label className={label}>發票號碼</label>
        <input className="input w-full" value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value.toUpperCase())} placeholder="發票號碼（選填）" />
      </fieldset>
      {item.photo && !removePhoto && (
        <>
          <label className={label}>收據照片</label>
          <div className="flex items-end gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={item.photo} alt="收據照片" className="h-24 w-24 cursor-pointer rounded-lg object-cover" onClick={() => setShowPhoto(true)} />
            {!locked && (
              <button type="button" className="btn btn-sm" onClick={() => setRemovePhoto(true)}>
                移除
              </button>
            )}
          </div>
        </>
      )}
      {item.photo && removePhoto && (
        <button type="button" className="mt-3 text-sm text-amber-700 underline" onClick={() => setRemovePhoto(false)}>
          照片會在儲存後移除（點這裡復原）
        </button>
      )}
      {!locked && (
        <div className="mt-4 flex gap-2">
          <button type="button" className="btn" onClick={remove} disabled={busy}>
            <Icon name="trash" size={16} />
            刪除
          </button>
          <button type="button" className="btn-primary flex-1" onClick={save} disabled={busy}>
            {busy ? '…' : '儲存'}
          </button>
        </div>
      )}
      {showPhoto && item.photo && <Lightbox url={item.photo} onClose={() => setShowPhoto(false)} />}
    </Sheet>
  );
}
