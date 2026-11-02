import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies } from 'next/headers';
import { getDb } from '@/db';
import { ADMIN_TTL, adminSessionValue } from './auth';
import { dmGroupId, isDm } from './types';

// LIFF 成員身份（計劃 B.3 v1 唯讀）：
// 身份＝LINE ID token 伺服器端驗證（LIFF ID 的前段就是 Login channel ID）；
// 成員資格＝先由 messages(group_id, sender_id) 推導，查不到再問 LINE 群成員 API（見 isGroupMember）。
// 硬約束：Login channel 必須與 Messaging API 同一個 LINE Provider，userId 才一致。

const COOKIE = 'gs_liff';
const TTL = 7 * 86_400; // 秒；成員資格每次請求都重新推導，cookie 只承載身份

// 示範模式（只給本機截圖／展示用）：LIFF 的身份與成員資格都來自 LINE，
// 而示範群組不是真的 LINE 群，所以在正常路徑下永遠進不去——成員版因此截不到圖。
// DEMO_MODE=1 時只對示範群組放行；正式站不設這個變數就完全沒有作用，
// 即使誤設，能看到的也只有 seed-demo.ts 寫死的假資料。
const DEMO_GROUP = 'DEMO-GROUP';
const demoMode = () => process.env.DEMO_MODE === '1';
export const isDemoGroup = (groupId: string) => demoMode() && groupId === DEMO_GROUP;

export const liffId = () => process.env.LIFF_ID ?? '';

function secret(): string {
  // 專用金鑰（商業計劃 G2）：不再借 LINE 驗簽密鑰。換 key 只會讓大家重新走一次 LIFF 自動登入。
  // ponytail: 未設 SESSION_SECRET 時退回舊的借用鏈，設好 env 後可拿掉
  const s = process.env.SESSION_SECRET ?? process.env.LINE_CHANNEL_SECRET ?? process.env.ADMIN_PASSWORD;
  if (!s) throw new Error('缺少 SESSION_SECRET，無法簽 LIFF session');
  return s;
}

const sign = (payload: string) => createHmac('sha256', secret()).update(payload).digest('hex');

// 驗 LINE ID token（https://developers.line.biz/en/reference/line-login/#verify-id-token）
export async function verifyIdToken(idToken: string): Promise<{ userId: string; name?: string } | null> {
  const channelId = liffId().split('-')[0];
  if (!channelId) return null;
  const res = await fetch('https://api.line.me/oauth2/v2.1/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
  });
  if (!res.ok) {
    console.warn('LIFF ID token 驗證失敗', res.status, await res.text());
    return null;
  }
  const json = await res.json();
  return json.sub ? { userId: json.sub, name: json.name } : null;
}

// 管理員身份綁 LINE 帳號（使用者 2026-07-26 選定）：LIFF 開啟即取得管理權，免密碼。
// 代價（已知並接受）：LINE 帳號等同後台鑰匙——帳號被盜或手機被借走即後台外洩。
export const isAdminLineUser = (userId: string) => {
  const admin = process.env.ADMIN_LINE_USER_ID?.trim();
  return !!admin && userId === admin;
};

// 與 /api/login、middleware 同一套 session 格式（HMAC 簽章＋到期時間，見 core/auth.ts）
export function adminCookieValue(): string | null {
  return process.env.ADMIN_PASSWORD ? adminSessionValue() : null;
}

// 認領頁連結（A5）：token = HMAC(groupId)，只擋路人亂猜群組 ID。點進去只看得到說明，不能認領——認領改用下方綁定碼。
export const claimToken = (groupId: string) => sign(`claim:${groupId}`).slice(0, 32);
export function verifyClaimToken(groupId: string, t: string | undefined): boolean {
  if (!t || t.length !== 32) return false;
  const expect = claimToken(groupId);
  return timingSafeEqual(Buffer.from(t), Buffer.from(expect));
}

// 群組綁定碼（取代群內認領連結：連結群裡誰都點得到，碼只在後台「群組」頁看得到）。
// 簽「公司＋第幾小時」：這小時和上一小時的碼都有效（1～2 小時），過期自動失效，不用建表。
// ponytail: 期限內可重複用（同公司綁多個群本來就合理）；外流的碼只能把群綁進「這家」公司，搶不走已有主人的群
const BIND_ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 個字，去掉 I O 0 1 免得手打混淆
const HOUR = 3_600_000;
export function bindCode(orgId: string, now = Date.now()): string {
  const h = Buffer.from(sign(`bind:${orgId}:${Math.floor(now / HOUR)}`), 'hex');
  return Array.from(h.subarray(0, 8), (b) => BIND_ABC[b & 31]).join('');
}
export const bindCodeOrg = (code: string, orgIds: string[], now = Date.now()): string | null =>
  orgIds.find((id) => code === bindCode(id, now) || code === bindCode(id, now - HOUR)) ?? null;
// 群訊息是不是綁定碼：整則就是碼，或「綁定群記 XXXXXXXX」；前面 @群記 也行
export function parseBindCode(text?: string): string | null {
  const s = (text ?? '').replace(/@\S+/g, '').replace('綁定群記', '').trim().toUpperCase();
  return /^[A-Z2-9]{8}$/.test(s) ? s : null;
}

// 管理員邀請連結：簽「公司＋到期時間」，過期自動失效，不用建表。
// ponytail: 期限內可重複使用、不能單獨撤銷——傳錯人就在設定頁「移除」；要單次使用再加 invites 表
export const INVITE_HOURS = 72;
export const inviteToken = (orgId: string, exp: number) => sign(`invite:${orgId}:${exp}`).slice(0, 32);
export function verifyInviteToken(orgId: string, exp: unknown, t: unknown): boolean {
  const e = Number(exp);
  if (typeof t !== 'string' || t.length !== 32 || !Number.isInteger(e) || e < Date.now() / 1000) return false;
  return timingSafeEqual(Buffer.from(t), Buffer.from(inviteToken(orgId, e)));
}

export function sessionCookieValue(userId: string): { name: string; value: string; maxAge: number } {
  const exp = Math.floor(Date.now() / 1000) + TTL;
  const payload = `${userId}.${exp}`;
  return { name: COOKIE, value: `${payload}.${sign(payload)}`, maxAge: TTL };
}

// 目前請求的 LIFF 使用者（cookie 簽章有效且未過期）；無效回 null
export async function liffUser(): Promise<string | null> {
  const raw = (await cookies()).get(COOKIE)?.value;
  // 示範模式沒有 LINE session 也給個假身份；能看到什麼仍由 isGroupMember 決定
  if (!raw) return demoMode() ? 'DEMO-USER' : null;
  const i = raw.lastIndexOf('.');
  if (i < 0) return null;
  const payload = raw.slice(0, i);
  const sig = raw.slice(i + 1);
  const expect = sign(payload);
  if (sig.length !== expect.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  const [userId, expStr] = [payload.slice(0, payload.lastIndexOf('.')), payload.slice(payload.lastIndexOf('.') + 1)];
  if (!userId || Number(expStr) < Date.now() / 1000) return null;
  return userId;
}

// 成員資格判定（計劃 B.3，v4 定案：LINE API 為權威）：
// 1) LINE 群成員 API——「現在是不是成員」的唯一權威。200＝在群內、404＝不在。
//    退群/被踢的人立刻失去讀寫權；bot 已離開的群組也自然關閉入口。
// 2) messages 推導——僅在 API 呼叫失敗（網路/服務異常）時的備援，避免 LINE 掛掉就全員鎖死。
//    注意順序不可對調：先查 messages 會讓「曾發過言」等於永久通行證（v4 修掉的安全缺陷）。
// 純匯入的自訂 group_id 一律 404＝非 LINE 群組，沒有成員，正確。
// 快取 10 分鐘：/g 要逐群判定，避免每次重整都打 N 次 API。
const memberCache = new Map<string, { ok: boolean; name?: string; at: number }>();
const MEMBER_TTL = 10 * 60_000;

export async function isGroupMember(groupId: string, userId: string): Promise<boolean> {
  if (isDemoGroup(groupId)) return true; // 只放行示範群組
  if (isDm(groupId)) return groupId === dmGroupId(userId); // 個人筆記：只有本人
  const key = `${groupId}|${userId}`;
  const hit = memberCache.get(key);
  if (hit && Date.now() - hit.at < MEMBER_TTL) return hit.ok;

  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (token) {
    const res = await fetch(
      `https://api.line.me/v2/bot/group/${encodeURIComponent(groupId)}/member/${encodeURIComponent(userId)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    ).catch(() => null);
    // 2xx＝成員、4xx＝不是成員（權威答案，含 404）；5xx 或連不上＝LINE 故障，才走備援
    if (res && res.status < 500) {
      const ok = res.ok;
      // 同一個回應順手留下 displayName（給 memberName 用）——不另打一次 API
      const name = ok ? ((await res.json().catch(() => null))?.displayName as string | undefined) : undefined;
      memberCache.set(key, { ok, name, at: Date.now() });
      return ok;
    }
    console.warn('LINE 群成員 API 不可用，改用 messages 推導備援', groupId, res?.status ?? 'no-response');
  }

  const { data } = await getDb()
    .from('messages')
    .select('id')
    .eq('group_id', groupId)
    .eq('sender_id', userId)
    .limit(1);
  const ok = !!data?.length;
  memberCache.set(key, { ok, at: Date.now() });
  return ok;
}

// 有沒有加群記好友：只有好友查得到個人檔案，404＝沒加。其他失敗當有加——這只是提示，LINE 打不通時別一直嘮叨。
// 只快取「有」：剛加好友的人下一次打開就不再看到提示
const friends = new Set<string>();
export async function isBotFriend(userId: string): Promise<boolean> {
  if (friends.has(userId)) return true;
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!token) return true;
  const res = await fetch(`https://api.line.me/v2/bot/profile/${encodeURIComponent(userId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => null);
  if (res?.ok) friends.add(userId);
  return res?.status !== 404;
}

/**
 * 這個 LINE 帳號「現在」在哪些群（成員版清單與首頁身分判定共用）。
 * 以 LINE 群成員 API 為權威（isGroupMember，10 分鐘快取）；排除未認領與群記已離開的群——
 * 那些群沒有整理結果，列出來只會是空頁。
 * first=true：只要知道「有沒有」——先試他講過話的群（查 DB 很便宜），找到一個就停，不逐群打 LINE API。
 */
export async function myGroups(
  userId: string,
  opts: { first?: boolean } = {},
): Promise<{ group_id: string; name: string | null }[]> {
  const db = getDb();
  const [{ data: rows }, { data: unc }, { data: note }] = await Promise.all([
    db.from('groups_view').select('group_id, name, org_id, left_at').order('last_at', { ascending: false }),
    db.from('orgs').select('id').eq('slug', 'unclaimed').maybeSingle(),
    db.from('groups').select('group_id, name').eq('group_id', dmGroupId(userId)).is('left_at', null).maybeSingle(),
  ]);
  const cand = (rows ?? []).filter((g: any) => !g.left_at && g.org_id !== unc?.id && !isDm(g.group_id)) as {
    group_id: string;
    name: string | null;
  }[];
  // 自己的個人筆記置頂（G8）；別人的一律不列
  if (note) {
    if (opts.first) return [note];
    cand.unshift(note);
  }
  if (opts.first) {
    const { data: spoke } = await db.from('messages').select('group_id').eq('sender_id', userId).limit(50);
    const pri = new Set((spoke ?? []).map((m: any) => m.group_id));
    cand.sort((a, b) => Number(pri.has(b.group_id)) - Number(pri.has(a.group_id)));
    for (const g of cand) if (await isGroupMember(g.group_id, userId)) return [g];
    return [];
  }
  const hits = await Promise.all(cand.map(async (g) => ((await isGroupMember(g.group_id, userId)) ? g : null)));
  return hits.filter(Boolean) as { group_id: string; name: string | null }[];
}

// 成員的 LINE 顯示名稱，用來把「可能是你的」待辦置頂（tasks.assignee 是自由文字暱稱，
// 與 userId 沒有對應表——最小版就是拿 displayName 去寬鬆比對，不建表）。
// 值來自 isGroupMember 那次呼叫順手快取的回應；備援路徑（LINE 故障）拿不到名字，回 null。
export async function memberName(groupId: string, userId: string): Promise<string | null> {
  if (isDemoGroup(groupId)) return '雅婷'; // seed-demo 裡她有兩筆待辦，「我的待辦」才有東西展示
  const key = `${groupId}|${userId}`;
  const hit = memberCache.get(key);
  if (!hit || Date.now() - hit.at >= MEMBER_TTL) await isGroupMember(groupId, userId);
  return memberCache.get(key)?.name ?? null;
}
