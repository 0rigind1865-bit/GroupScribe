import { getDb } from '@/db';
import { safeNext } from '@/http';

// 漏斗（商業計劃 L1）：記成員從哪個觸點打開 LIFF。
// 觸點連結帶 ?src=，單群觸點再帶 ?g=<groupId> 直接進該群（見 ingest.ts 的 liffUrl）。

export const SOURCES = ['notice', 'answer', 'digest', 'pin', 'richmenu'] as const;
export type Source = (typeof SOURCES)[number];

type Sp = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

// LIFF 帶 query 開啟時，第一次載入 query 會包在 liff.state 裡（liff.init 之後才會轉正）；
// 已有 session cookie 的人不會跑 liff.init，所以伺服端要自己拆 liff.state。
export function parseLiffEntry(sp: Sp): { g: string | null; src: Source | null } {
  const q = new URLSearchParams();
  const state = one(sp['liff.state']);
  if (state) {
    const i = state.indexOf('?');
    if (i >= 0) new URLSearchParams(state.slice(i + 1)).forEach((v, k) => q.set(k, v));
  }
  for (const k of ['g', 'src']) {
    const v = one(sp[k]);
    if (v) q.set(k, v);
  }
  const src = q.get('src');
  const g = q.get('g')?.trim();
  return { g: g || null, src: (SOURCES as readonly string[]).includes(src ?? '') ? (src as Source) : null };
}

/**
 * LIFF 深連結的目的頁（https://liff.line.me/<id>/o/acme/inbox?group=… 這種）。
 * LINE 會先開 endpoint，把「/o/acme/inbox?group=…」包在 liff.state；沒 session 的人由 liff.init 轉過去，
 * 但已有 session cookie 的人不跑 liff.init——伺服端不拆的話，路徑就丟了，人會被帶回上次的頁面。
 * 只有路徑（/ 開頭）才算；只帶 query（?g=…）的交給 parseLiffEntry。
 */
export function liffStatePath(sp: Sp): string | null {
  const p = safeNext(one(sp['liff.state']));
  return p && !/^\/(\?|$)/.test(p) ? p : null;
}

// step：liff_open（成員從哪個觸點打開）；ref_open／ref_signup／ref_paid（推薦連結被打開／建立組織／第一次付費，src/org/referral.ts）
// line_user_id 可為 null：推薦連結被打開時對方多半還沒登入
type Row = { org_id?: string | null; group_id?: string | null; line_user_id: string | null; step: string; source: Source | null };
type Db = { from: (t: string) => { insert: (r: Row) => PromiseLike<{ error: { message: string } | null }> } };

// 記一筆；任何失敗（表還沒建、網路）都吞掉——漏斗是量測，不能擋住成員看內容
export async function logFunnel(row: Row, db: Db = getDb() as unknown as Db): Promise<boolean> {
  try {
    const { error } = await db.from('funnel_events').insert(row);
    if (error) console.warn('漏斗事件寫入失敗（migration 021 跑了嗎？）', error.message);
    return !error;
  } catch (e) {
    console.warn('漏斗事件寫入失敗', e);
    return false;
  }
}
