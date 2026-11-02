import { getDb, MEDIA_BUCKET } from '@/db';
import { orgHasExpense, receiptCategoriesOf, recordReceipt, recordTextExpense, receiptReply } from '@/expense/record';
import type { Receipt } from '@/expense/receipt';
import { getConnector, getVision } from './config';
import { indexText } from './indexer';
import { answer } from './query';
import { bindCodeOrg, claimToken, parseBindCode } from './liff';
import { aiScope, isQuotaError } from './quota';
import { dmGroupId, isDm, type NormalizedEvent, type NormalizedMessage } from './types';

// ── 未認領歸戶（商業計劃 A5）──
// 共用一個 bot：新群預設歸 'unclaimed' org（migration 016）。認領前不落地訊息、不抽取、不索引，
// 被 @ 只回認領連結。orgs 表沒有 'unclaimed'（migration 016 未跑）時整段停用，維持舊行為。
let unclaimedId: string | null | undefined; // undefined＝尚未查
async function unclaimedOrgId(): Promise<string | null> {
  if (unclaimedId !== undefined) return unclaimedId;
  const { data } = await getDb().from('orgs').select('id').eq('slug', 'unclaimed').maybeSingle();
  // 查不到不快取：migration 016 可能在容器啟動後才跑，下一則訊息再查一次即可生效
  if (data?.id) unclaimedId = data.id;
  return data?.id ?? null;
}
// ponytail: in-memory 60 秒快取；認領端點會呼叫 forgetGroupOrg 立即失效（單容器前提）
const orgCache = new Map<string, { claimed: boolean; at: number }>();
const ORG_TTL = 60_000;
export async function isUnclaimed(groupId: string): Promise<boolean> {
  const uid = await unclaimedOrgId();
  if (!uid) return false;
  const hit = orgCache.get(groupId);
  if (hit && Date.now() - hit.at < ORG_TTL) return !hit.claimed;
  const { data } = await getDb().from('groups').select('org_id').eq('group_id', groupId).maybeSingle();
  const claimed = !!data && data.org_id !== uid; // 無列＝還沒 upsert 過＝未認領
  orgCache.set(groupId, { claimed, at: Date.now() });
  return !claimed;
}
export const forgetGroupOrg = (groupId: string) => orgCache.delete(groupId);

// 未綁定說明：reply 免費；連結需要公開網址（APP_BASE_URL）
export function claimNotice(groupId: string): string {
  const base = process.env.APP_BASE_URL?.replace(/\/$/, '');
  const link = base ? `${base}/claim/${encodeURIComponent(groupId)}?t=${claimToken(groupId)}` : null;
  // 連結只是說明頁（LINE 會畫成帶 logo 的預覽卡），點了不能認領：群裡誰都點得到連結，鑰匙改成後台才拿得到的綁定碼
  return `大家好，我是群記 🦉
我會把群裡的對話整理成行程、待辦和公告，平常不說話。

這個群還沒綁定公司，所以我還沒開始記錄。
請公司管理員到群記後台的「群組」頁，複製「綁定碼」貼到這個群。
${link ? `第一次用？看這裡：\n${link}\n` : ''}
7 天內沒綁定，我會自動離開。`;
}

// 未認領超過 N 天自動退群（每日 cron 由 /api/digest 順手呼叫）：陌生群不燒費、不留資料
export async function leaveStaleUnclaimed(days = 7): Promise<number> {
  const uid = await unclaimedOrgId();
  const connector = getConnector();
  if (!uid || !connector.leaveGroup) return 0;
  const db = getDb();
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data } = await db.from('groups').select('group_id').eq('org_id', uid).is('left_at', null).lt('updated_at', cutoff);
  let n = 0;
  for (const g of data ?? []) {
    if (!(await connector.leaveGroup(g.group_id))) continue;
    const now = new Date().toISOString();
    await db.from('groups').update({ left_at: now, updated_at: now }).eq('group_id', g.group_id);
    n++;
  }
  return n;
}

// v2（2026-09-26，G7）：改三段、明寫「由認領的公司管理、可匯出」——措辭變了，consent_log 要分得出來
const NOTICE_VERSION = 'v2';
// LIFF 成員入口網址；未設定 LIFF_ID 時回 null，所有引用處自然省略該行
// q：觸點來源（src）與單群深連結（g），給漏斗量測用（L1，src/core/funnel.ts）
// path：直達某一頁（例如 /o/acme/inbox）；params：該頁要的 query（例如 group）
export const liffUrl = (q?: { g?: string; src?: string; path?: string; params?: Record<string, string> }): string | null => {
  if (!process.env.LIFF_ID) return null;
  const p = new URLSearchParams(q?.params);
  if (q?.g) p.set('g', q.g);
  if (q?.src) p.set('src', q.src);
  const qs = p.toString();
  return `https://liff.line.me/${process.env.LIFF_ID}${q?.path ?? ''}${qs ? `?${qs}` : ''}`;
};

// 記帳回覆的連結：直接打開那一筆的編輯視窗（收據記過了＝原本那筆）
const expenseLink = (r: Receipt) => liffUrl({ path: '/a/expense', params: r.id ? { tab: 'list', id: r.id } : undefined });

// 進群告知的內建預設；各 org 可在 /settings 改寫（org_settings.join_notice_text）
export const DEFAULT_NOTICE = `大家好，我是群記 🦉（群組工作助理）
我會安靜記錄本群的文字、圖片、PDF，整理成行程、待辦和公告。平常不說話，要查資料就 @我（例如「上次報價多少」）。

【誰看得到】
本群整理由認領此群的公司管理，管理者可以查看與匯出；成員也能從下方連結查看。

【隱私】
・把我移出群組就停止記錄
・收回的訊息會同步刪除
・想刪除全部資料，請找管理者`;

// 告知文末附成員入口與訂閱引導。
// 這是唯一天然到達全體成員的觸點——入口不在這裡講，成員幾乎不會知道它存在（審查 P0）。
// 加好友的說明用「點頭像」而非搜尋 ID：在群組裡點 bot 頭像就有「加入好友」，不必知道帳號 ID。
// G7：整段（含預設告知）控制在 400 字內，tests/core.test.ts 有守
export const withLiffEntry = (text: string): string => {
  const url = liffUrl({ src: 'notice' });
  const base = process.env.APP_BASE_URL?.replace(/\/$/, '');
  const legal = base ? `\n\n服務條款 ${base}/terms ・ 隱私權政策 ${base}/privacy` : '';
  if (!url) return text + legal;
  return `${text}

【看整理、訂閱提醒】
👉 ${url}
想每天收到提醒：先點我的頭像「加入好友」，再從上面連結打開提醒。只有你收得到，群裡不會出現訊息。${legal}`;
};

// 進群告知會被聊天沖走，LINE 也不開放 bot 自己設公告：另送一則短訊，請管理員設成群組公告，
// 成員（尤其不熟手機的）才有一個永遠在群組最上面的入口
export const pinNotice = (groupId: string): string | null => {
  const url = liffUrl({ g: groupId, src: 'pin' });
  return url && `📌 行程、待辦都在這裡 👉 ${url}\n\n（管理員：長按這則訊息，選「設為公告」，大家隨時在群組最上面找得到）`;
};

// 低資訊過濾（規劃書第 1 節推論 3）：只留原始紀錄，不進解析與向量化
// ponytail: 規則式全字匹配，誤放行只是多一點 embedding 費用，之後照實際數據調整
const LOW_INFO_RE =
  /^(好|好的|好喔|好哦|OK|ok|Ok|OKAY|okay|收到|了解|瞭解|嗯+|恩+|哦+|喔+|讚|辛苦了|謝謝|感謝|沒問題|\+1|👍|🙏|😂|❤️|\[貼圖\]|\[照片\]|\[影片\]|\[檔案\]|\[語音訊息\])[!！。.~～\s]*$/;

export function isLowInfo(text?: string | null): boolean {
  const t = (text ?? '').trim();
  if (!t) return true;
  return LOW_INFO_RE.test(t);
}

// 索引與問答脈絡用的來源標頭：[時間 人名] —— 答案附來源就靠它
export function label(at: Date, name?: string | null): string {
  const t = at.toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  return `[${t} ${name ?? '未知成員'}] `;
}

// MVP 單一 channel：找不到就自動建一列（多 channel 地基已在 schema，見規劃書 6.3）
let cachedChannelId: string | null = null;
export async function getChannelId(): Promise<string> {
  if (cachedChannelId) return cachedChannelId;
  const db = getDb();
  const platform = process.env.CONNECTOR ?? 'line';
  const { data } = await db.from('channels').select('id').eq('platform', platform).limit(1).maybeSingle();
  if (data) return (cachedChannelId = data.id);
  const { data: created, error } = await db
    .from('channels')
    .insert({ platform, credentials_ref: 'env' })
    .select('id')
    .single();
  if (error) throw error;
  return (cachedChannelId = created.id);
}

// 1:1 但還不屬於任何公司：不記錄任何內容，只回引導（reply 免費）。
export function dmNotice(): string {
  const base = process.env.APP_BASE_URL?.replace(/\/$/, '');
  const url = liffUrl({ src: 'notice' }); // 群裡的成員加好友也會收到這則：他們要的是看整理，不是怎麼開通
  return `你好，我是群記 🦉
我主要在 LINE 群組裡工作：把我邀進你的工作群，我會安靜把對話整理成行程、待辦與公告。
${url ? `\n你的群組已經有群記了？看整理 👉 ${url}\n` : ''}
想自己開始用：
1. 打開你的 LINE 群 → 邀請 → 選「群記」
2. 把群記後台「群組」頁的綁定碼貼到群裡
（LINE 規定一個群只能有一個官方帳號：群裡已有其他機器人時，要先移出它）

公司綁定好群組之後，這個 1:1 聊天室也會變成你的個人筆記。
${base ? `看看群記怎麼運作：${base}/about` : ''}
（在那之前，這個 1:1 聊天室我不會記錄任何內容）`.trim();
}

// ── 個人筆記（商業計劃 G8）──
// 1:1 聊天室＝group_id「dm:<userId>」的群，歸到本人所屬的 org；不佔 max_groups、AI 用量照算。
// 1:1 沒有沉默契約，但每句都回會像客服：問句（句尾問號、或「查／找」開頭）才回答，其餘靜默記錄。
export const DM_ASK_RE = /[?？]\s*$|^\s*[查找]/;
const PERSONAL_NOTICE = `你好，我是群記 🦉 這裡是你的個人筆記。
・丟進來的文字、圖片、PDF、語音，我會安靜整理成行程、待辦與筆記
・要查資料就用問句（例如「上次報價多少？」或「查 車號」），我才會回
・也可以私下問你所在群組的事，我會一起查、並告訴你出自哪個群
・只有你自己看得到；封鎖我即停止記錄`;

const dmReady = new Set<string>(); // 本程序已確認歸好戶的個人筆記
async function ensureDmGroup(userId: string): Promise<boolean> {
  const gid = dmGroupId(userId);
  if (dmReady.has(gid)) return true;
  const db = getDb();
  const [{ data: g }, uncId] = await Promise.all([
    db.from('groups').select('org_id, left_at').eq('group_id', gid).maybeSingle(),
    unclaimedOrgId(),
  ]);
  let orgId: string | null = g?.org_id && g.org_id !== uncId ? g.org_id : null;
  if (!orgId) {
    // ponytail: 屬於多個 org 時取 owner 那個（其次第一筆）；有人要選再做 LIFF 選單
    const { data: mem } = await db.from('org_members').select('org_id, role').eq('line_user_id', userId);
    orgId = (mem ?? []).sort((a: any, b: any) => Number(b.role === 'owner') - Number(a.role === 'owner'))[0]?.org_id ?? null;
    // 報帳（X1）：員工不是 org 管理員，但所屬公司有開報帳時，也要能私訊收據。
    // 只限開了報帳的公司——沒開的公司行為完全不變，不會突然開始記員工私訊、燒 AI
    if (!orgId) {
      const { data: emps } = await db.from('employees').select('org_id').eq('line_user_id', userId).eq('status', 'active');
      for (const e of emps ?? []) {
        if (await orgHasExpense(e.org_id)) {
          orgId = e.org_id;
          break;
        }
      }
    }
    if (!orgId) return false; // 不屬任何公司：不記錄
  }
  if (!g || g.org_id !== orgId || g.left_at) {
    const { error } = await db
      .from('groups')
      .upsert({ group_id: gid, org_id: orgId, name: '我的筆記', left_at: null, updated_at: new Date().toISOString() });
    if (error) throw error;
    forgetGroupOrg(gid);
  }
  dmReady.add(gid);
  return true;
}

// 加好友：屬於某家公司 → 開個人筆記＋隱私告知（記 consent）；否則回引導
async function handleFollow(userId: string, replyToken: string | undefined, channelId: string) {
  const connector = getConnector();
  if (!(await ensureDmGroup(userId))) {
    if (replyToken) await connector.reply(replyToken, dmNotice());
    return;
  }
  await getDb().from('consent_log').insert({ group_id: dmGroupId(userId), channel_id: channelId, notice_version: NOTICE_VERSION });
  const url = liffUrl();
  if (replyToken) await connector.reply(replyToken, url ? `${PERSONAL_NOTICE}\n\n📋 看整理結果 👉 ${url}` : PERSONAL_NOTICE);
}

export async function handleEvent(ev: NormalizedEvent, channelId: string): Promise<void> {
  if (ev.kind === 'follow') return handleFollow(ev.userId, ev.replyToken, channelId);
  if (ev.kind === 'join') return handleJoin(ev.groupId, ev.replyToken);
  if (ev.kind === 'leave') return handleLeave(ev.groupId);
  if (ev.kind === 'unsend') return handleUnsend(ev.groupId, ev.messageId);
  return handleMessage(ev.message, channelId);
}

// ── 群組身分（名稱/頭貼）lazy upsert ─────────────────────
// upsert 紀律：這裡只寫 name/picture_url/left_at/updated_at，絕不碰 category（人工設定），
// PostgREST upsert 只 SET payload 內欄位，兩邊不互踩。
const groupNamed = new Set<string>(); // 本程序已確認 groups.name 有值
const groupTriedAt = new Map<string, number>(); // ponytail: 拿不到名稱時每小時最多重試一次

export async function ensureGroupProfile(groupId: string): Promise<void> {
  if (groupNamed.has(groupId)) return;
  const now = Date.now();
  if (now - (groupTriedAt.get(groupId) ?? 0) < 3_600_000) return;
  groupTriedAt.set(groupId, now);

  const db = getDb();
  const { data } = await db.from('groups').select('name').eq('group_id', groupId).maybeSingle();
  if (data?.name) {
    groupNamed.add(groupId);
    return;
  }
  const summary = await getConnector().resolveGroupSummary?.(groupId).catch(() => undefined);
  const row: Record<string, unknown> = { group_id: groupId, updated_at: new Date().toISOString() };
  if (summary?.name) {
    row.name = summary.name;
    row.picture_url = summary.pictureUrl ?? null;
    groupNamed.add(groupId);
  }
  // 取不到也 upsert 空列標記「已嘗試」（回補據此跳過）
  const { error } = await db.from('groups').upsert(row);
  if (error) console.error('groups upsert 失敗', groupId, error);
}

// bot 被移出群組：標記 left_at（停止收集的證據；名稱回補跳過此群）
async function handleLeave(groupId: string) {
  dmReady.delete(groupId);
  const { error } = await getDb()
    .from('groups')
    .upsert({ group_id: groupId, left_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  if (error) console.error('標記群組離開失敗', groupId, error);
}

// 進群告知設定（商業計劃 G1）：每家公司各一份，存在 org_settings；沒有列或沒填＝「開啟＋內建預設」
export async function noticeFor(orgId: string): Promise<{ enabled: boolean; text: string }> {
  const { data } = await getDb()
    .from('org_settings')
    .select('join_notice_enabled, join_notice_text')
    .eq('org_id', orgId)
    .maybeSingle();
  return { enabled: data?.join_notice_enabled ?? true, text: (data?.join_notice_text ?? '').trim() || DEFAULT_NOTICE };
}

// 發隱私告知＋記 consent（關閉＝沒告知，就不該留「已告知」記錄）。
// 有 replyToken（剛進群）用免費的 reply；認領時已沒有 replyToken，改 push 到群組（佔 1 則額度）。
// prefix：綁定成功那句接在告知前面，同一則 reply 送出（告知關閉時只送 prefix）
export async function sendJoinNotice(groupId: string, orgId: string, replyToken?: string, prefix = ''): Promise<void> {
  const { enabled, text } = await noticeFor(orgId);
  const connector = getConnector();
  if (!enabled) return void (replyToken && prefix && (await connector.reply(replyToken, prefix)));
  const msg = (prefix ? `${prefix}\n\n` : '') + withLiffEntry(text);
  const pin = pinNotice(groupId);
  const sent = replyToken ? (await connector.reply(replyToken, pin ? [msg, pin] : msg), 'ok') : await connector.push?.(groupId, msg);
  if (sent !== 'ok') return console.error('進群告知送出失敗', groupId, sent);
  await getDb()
    .from('consent_log')
    .insert({ group_id: groupId, channel_id: await getChannelId(), notice_version: NOTICE_VERSION });
}

// 群裡貼綁定碼 → 歸到那家公司（取代群內認領連結：碼只在後台看得到，一般員工、其他公司的人拿不到）。
// 已有主人的群不換主人（要換找平台擁有者移轉）。回 true＝是有效的碼、已回覆，不再當一般訊息存。
async function bindByCode(groupId: string, code: string, replyToken: string, unclaimed: boolean): Promise<boolean> {
  const db = getDb();
  const reply = (t: string) => getConnector().reply(replyToken, t);
  const { data: orgs } = await db.from('orgs').select('id, name').neq('slug', 'unclaimed');
  const orgId = bindCodeOrg(code, (orgs ?? []).map((o) => o.id));
  const name = orgs?.find((o) => o.id === orgId)?.name;
  if (!orgId) {
    // 已認領的群：碼對不上多半只是剛好 8 個英數字的普通訊息，照常記錄
    if (unclaimed) await reply('這組綁定碼不對或已過期。請到群記後台的「群組」頁拿新的一組，再貼一次。');
    return unclaimed;
  }
  if (!unclaimed) {
    const { data: g } = await db.from('groups').select('org_id, orgs(name)').eq('group_id', groupId).maybeSingle();
    const owner = (g as { org_id?: string; orgs?: { name?: string } | null } | null) ?? null;
    await reply(owner?.org_id === orgId ? `這個群已經綁定「${name}」了。` : `這個群已由「${owner?.orgs?.name ?? '其他公司'}」管理，不能再綁定到「${name}」。`);
    return true;
  }
  // 方案上限（migration 017）：free＝1 群
  const [{ data: st }, { count }] = await Promise.all([
    db.from('org_settings').select('max_groups').eq('org_id', orgId).maybeSingle(),
    db.from('groups').select('group_id', { count: 'exact', head: true }).eq('org_id', orgId).is('left_at', null).not('group_id', 'like', 'dm:%'),
  ]);
  const max = st?.max_groups ?? 1;
  if ((count ?? 0) >= max) {
    await reply(`「${name}」的方案群組數已用滿（${count} / ${max}）。請到群記後台升級，再貼一次綁定碼。`);
    return true;
  }
  const now = new Date().toISOString();
  const { error } = await db.from('groups').upsert({ group_id: groupId, org_id: orgId, claimed_at: now, updated_at: now }, { onConflict: 'group_id' });
  if (error) {
    console.error('綁定失敗', groupId, error);
    await reply('綁定失敗，請稍後再貼一次。');
    return true;
  }
  forgetGroupOrg(groupId); // 下一則訊息立刻開始記錄
  // 第一次告知會被記錄：綁定成功那句＋該公司的進群告知，一則 reply 送出（免費）
  await sendJoinNotice(groupId, orgId, replyToken, `✅ 已綁定到「${name}」，從現在開始記錄。`);
  return true;
}

// 進群：發一次隱私告知（各 org 在 /settings 編輯與開關）＋寫 consent log，之後保持沉默
async function handleJoin(groupId: string, replyToken: string | undefined) {
  const db = getDb();
  // 不論告知開關都記錄群組（重新加入 → 清除離開標記、補名稱）。新列的 org_id 走欄位預設＝未認領
  await db.from('groups').upsert({ group_id: groupId, left_at: null, updated_at: new Date().toISOString() });
  groupNamed.delete(groupId);
  groupTriedAt.delete(groupId);
  forgetGroupOrg(groupId);
  await ensureGroupProfile(groupId);

  // 未認領：只回認領連結，不發告知、不記 consent（認領時由 /api/group/claim 補發）
  if (await isUnclaimed(groupId)) {
    if (replyToken) await getConnector().reply(replyToken, claimNotice(groupId));
    return;
  }
  // 重新加入已認領的群：用該群所屬公司的告知
  const { data: g } = await db.from('groups').select('org_id').eq('group_id', groupId).maybeSingle();
  if (g?.org_id) await sendJoinNotice(groupId, g.org_id, replyToken);
}

// 收回訊息 → 對應刪除訊息、向量、媒體原檔（規劃書第 10 節）
async function handleUnsend(groupId: string, platformMessageId: string) {
  const db = getDb();
  const { data: msg } = await db
    .from('messages')
    .select('id, media_assets(id, storage_path)')
    .eq('group_id', groupId)
    .eq('message_id', platformMessageId)
    .maybeSingle();
  if (!msg) return;
  const assets: { id: string; storage_path: string }[] = (msg as any).media_assets ?? [];
  await db.from('embeddings').delete().in('source_id', [msg.id, ...assets.map((a) => a.id)]);
  if (assets.length) await db.storage.from(MEDIA_BUCKET).remove(assets.map((a) => a.storage_path));
  await db.from('messages').delete().eq('id', msg.id); // media_assets 由 FK cascade 帶走

  // 刪除邊界延伸到抽取產物：收回訊息的內容已固化在 events/tasks/notes 的 title/body 裡，
  // 只刪 messages 等於沒兌現告知裡的「收回的訊息會同步刪除對應紀錄」。
  // 刻意不自動刪項目——可能已被人工確認、含其他來源的知識；改為標回待確認由人裁決（浮進收件匣）。
  await unlinkFromItems(groupId, msg.id);
}

async function unlinkFromItems(groupId: string, messageId: string) {
  const db = getDb();
  const now = new Date().toISOString();
  for (const table of ['events', 'tasks', 'notes'] as const) {
    // 欄位分表選：events/tasks 有 note、notes 有 body（選錯欄位 PostgREST 直接 400，
    // 只解構 data 會讓整段變成靜默 no-op——本函式初版就是這樣壞掉的）
    const field = table === 'notes' ? 'body' : 'note';
    const { data: rows, error: selErr } = await db
      .from(table)
      .select(`id, ${field}, source_message_ids`)
      .eq('group_id', groupId)
      .contains('source_message_ids', [messageId]);
    if (selErr) {
      console.error('unsend 反查失敗', table, selErr);
      continue;
    }
    for (const r of rows ?? []) {
      const rest = ((r as any).source_message_ids ?? []).filter((x: string) => x !== messageId);
      const flag = '（來源訊息已被收回，請確認內容是否仍正確）';
      const cur = ((r as any)[field] ?? '') as string;
      const patch: Record<string, unknown> = {
        source_message_ids: rest,
        needs_confirmation: true,
        updated_at: now,
      };
      if (!cur.includes(flag)) patch[field] = cur ? `${cur}\n${flag}` : flag;
      const { error } = await db.from(table).update(patch).eq('id', r.id);
      if (error) console.error('unsend 連動標記失敗', table, r.id, error);
    }
  }
}

// 重試路徑沒有原始 Content-Type（只存了 kind），依 kind 還原。
// LINE 語音是 m4a 容器；Gemini 認 audio/mp4，不認 audio/x-m4a。
export const mimeOfKind = (kind: string) =>
  kind === 'pdf' ? 'application/pdf' : kind === 'audio' ? 'audio/mp4' : 'image/jpeg';

// 待解析媒體的自動重試（審查 P0：解析失敗只留一行 log，等人記得敲 curl＝知識默默流失）。
// 每次 webhook 順手清幾筆，遇 429（配額用完）立刻停手不燒錢。/api/process 降為手動保險閥。
const RETRY_PER_TICK = 3;
const MAX_ATTEMPTS = 3; // 同一個 asset 失敗這麼多次就不再自動重試，避免壞檔霸佔名額並無限燒錢
// in-memory 狀態（重啟即清空，等同「重啟後再給一次機會」）：
// attempts 記失敗次數避免餓死其他 pending；inFlight 防併發 webhook 重複解析同一筆。
const mediaAttempts = new Map<string, number>();
const mediaInFlight = new Set<string>();

export async function retryPendingMedia(groupId: string): Promise<number> {
  const db = getDb();
  // 多撈一些再於 JS 過濾：DB 層無法排除「已失敗多次」與「處理中」的 asset
  const { data: assets, error } = await db
    .from('media_assets')
    .select('id, kind, storage_path, messages!inner(group_id, sender_name, created_at)')
    .eq('messages.group_id', groupId)
    .eq('status', 'pending')
    .limit(RETRY_PER_TICK * 5);
  if (error) {
    console.error('查詢待解析媒體失敗', groupId, error);
    return 0;
  }
  const queue = (assets ?? [])
    .filter((a: any) => !mediaInFlight.has(a.id) && (mediaAttempts.get(a.id) ?? 0) < MAX_ATTEMPTS)
    .slice(0, RETRY_PER_TICK);

  let done = 0;
  for (const a of queue) {
    mediaInFlight.add(a.id);
    try {
      const { data: blob } = await db.storage.from(MEDIA_BUCKET).download(a.storage_path);
      if (!blob) {
        mediaAttempts.set(a.id, (mediaAttempts.get(a.id) ?? 0) + 1); // 原檔不見了也算一次，別無限重抓
        continue;
      }
      const msg = a.messages as unknown as { group_id: string; sender_name: string | null; created_at: string };
      await analyzeAsset(
        a.id,
        msg.group_id,
        Buffer.from(await blob.arrayBuffer()),
        mimeOfKind(a.kind),
        new Date(msg.created_at),
        msg.sender_name,
      );
      mediaAttempts.delete(a.id);
      done++;
    } catch (e) {
      const emsg = String((e as Error)?.message ?? e);
      const quota = /429|RESOURCE_EXHAUSTED|spending cap/i.test(emsg) || isQuotaError(e); // 全站配額或該 org 月額度
      // 配額用完不是這個檔的錯，不計入失敗次數，直接停手等下次
      if (!quota) mediaAttempts.set(a.id, (mediaAttempts.get(a.id) ?? 0) + 1);
      console.error('媒體解析重試失敗', a.id, quota ? '（配額用完，本輪停手）' : `（第 ${mediaAttempts.get(a.id)} 次）`, emsg);
      if (quota) break;
    } finally {
      mediaInFlight.delete(a.id);
    }
  }
  return done;
}

async function handleMessage(m: NormalizedMessage, channelId: string) {
  const db = getDb();
  const connector = getConnector();
  // 個人筆記：先歸戶（不屬任何公司就只回引導、不記錄），問句才算「被 @」
  if (isDm(m.groupId)) {
    if (!m.senderId || !(await ensureDmGroup(m.senderId))) {
      if (m.replyToken) await connector.reply(m.replyToken, dmNotice());
      return;
    }
    const ask = m.type === 'text' && DM_ASK_RE.test(m.text ?? '');
    m = { ...m, mentionsBot: ask, question: ask ? m.text : undefined };
  }
  const code = !isDm(m.groupId) && m.type === 'text' && m.replyToken ? parseBindCode(m.text) : null;
  // 未認領的群：零落地（不存訊息、不抓媒體、不索引）；貼綁定碼就綁定，被 @ 才回說明
  if (await isUnclaimed(m.groupId)) {
    if (code) await bindByCode(m.groupId, code, m.replyToken!, true);
    else if (m.mentionsBot && m.replyToken) await connector.reply(m.replyToken, claimNotice(m.groupId));
    return;
  }
  if (code && (await bindByCode(m.groupId, code, m.replyToken!, false))) return;
  await ensureGroupProfile(m.groupId).catch((e) => console.error('群組名稱更新失敗', e));
  const senderName = m.senderId ? await connector.resolveSenderName?.(m.groupId, m.senderId) : undefined;

  const lowInfo = m.type === 'text' ? isLowInfo(m.text) : m.type === 'other';
  const { data: row, error } = await db
    .from('messages')
    .insert({
      channel_id: channelId,
      group_id: m.groupId,
      sender_id: m.senderId,
      sender_name: senderName,
      type: m.type,
      text: m.text,
      message_id: m.messageId,
      is_low_info: lowInfo,
      source: m.source,
      created_at: m.timestamp.toISOString(),
    })
    .select('id')
    .single();
  if (error) {
    if ((error as { code?: string }).code === '23505') return; // webhook 重送：同一則訊息已處理過
    throw error;
  }

  // 被 @ 就先回答（replyToken 有時效，優先處理）
  if (m.mentionsBot && m.replyToken) {
    const q = (m.question ?? '').trim();
    const a = q
      ? await answer(m.groupId, q).catch((e) => {
          if (isQuotaError(e)) return String(e.message); // 額度用完：直接講原因，不要裝成錯誤
          console.error('問答失敗', e);
          return '查詢時發生錯誤，請稍後再試。';
        })
      : '請在 @我 之後接著輸入問題。';
    // 尾端附成員入口：問答是唯一天然到達全體成員的觸點，順手把兩個入口接起來
    const url = liffUrl({ g: m.groupId, src: 'answer' });
    await connector.reply(m.replyToken, url ? `${a}\n\n📋 完整行程／待辦 👉 ${url}` : a);
  }

  // 圖片 / PDF：抓原檔 → Storage → Vision 解析 → 索引
  if (m.mediaRef && (m.type === 'image' || m.type === 'pdf' || m.type === 'audio')) {
    const receipt = await processMedia(row.id, m, senderName).catch((e) => {
      console.error('媒體處理失敗（asset 留 pending，可用 POST /api/process 重跑）', e);
      return null;
    });
    // 1:1 收據記好了就回一句（reply 免費；replyToken 有時效，所以在這裡當下回，不排隊）
    if (receipt && m.replyToken) await connector.reply(m.replyToken, receiptReply(receipt, expenseLink(receipt))).catch(() => {});
  }

  // 1:1 文字「午餐 120」→ 記一筆報帳並回覆（X2-6）；不是問句才看，問句交給上面的問答
  if (isDm(m.groupId) && m.type === 'text' && m.text && !m.mentionsBot) {
    const exp = await recordTextExpense({ groupId: m.groupId, text: m.text, at: m.timestamp, senderName }).catch(() => null);
    if (exp && m.replyToken) await connector.reply(m.replyToken, receiptReply(exp, expenseLink(exp))).catch(() => {});
  }

  // 有資訊量的文字才進索引；額度用完只略過索引（訊息已存，/api/reindex 可事後補）
  if (m.type === 'text' && !lowInfo && m.text) {
    await indexText(m.groupId, 'message', row.id, label(m.timestamp, senderName) + m.text, m.timestamp).catch((e) => {
      if (!isQuotaError(e)) throw e;
    });
  }
}

async function processMedia(messageRowId: string, m: NormalizedMessage, senderName?: string): Promise<Receipt | null> {
  const db = getDb();
  const { data, mime } = await getConnector().fetchMedia(m.mediaRef!);
  const path = `${m.groupId}/${m.messageId ?? messageRowId}`;
  const up = await db.storage.from(MEDIA_BUCKET).upload(path, data, { contentType: mime, upsert: true });
  if (up.error) throw up.error;
  const { data: asset, error } = await db
    .from('media_assets')
    .insert({ message_id: messageRowId, kind: m.type, storage_path: path })
    .select('id')
    .single();
  if (error) throw error;
  // 送 AI 用正規化的 mime：LINE 語音回 audio/x-m4a，Gemini 不認（Storage 仍存原始 Content-Type）
  return analyzeAsset(asset.id, m.groupId, data, m.type === 'audio' ? mimeOfKind('audio') : mime, m.timestamp, senderName);
}

// Vision 解析＋索引；/api/process 重跑 pending 時也走這裡
export async function analyzeAsset(
  assetId: string,
  groupId: string,
  data: Buffer,
  mime: string,
  at: Date,
  senderName?: string | null,
): Promise<Receipt | null> {
  // 個人筆記的圖：帶該公司的報帳分類給 AI 挑（X2-4）；群組的圖不記帳，用不到
  const receiptCategories = isDm(groupId) ? await receiptCategoriesOf(groupId) : undefined;
  return aiScope(groupId, async () => {
  const r = await getVision().analyze(data, mime, { receiptCategories });
  // 先建索引再標 done：順序反過來的話，索引失敗（例如 embedding 撞配額）會留下
  // 「status=done 但查不到內容」的黑洞——不列入積壓數、也永遠不會被重試。
  const text = [r.summary, r.ocrText].filter(Boolean).join('\n');
  if (text) await indexText(groupId, 'media', assetId, `${label(at, senderName)}[${r.category}] ${text}`, at);
  await getDb()
    .from('media_assets')
    .update({
      ocr_text: r.ocrText,
      vision_summary: r.summary,
      category: r.category,
      status: 'done',
      processed_at: new Date().toISOString(),
    })
    .eq('id', assetId);
  // 1:1 私訊的收據 → 記一筆報帳（X1）；重試路徑也會記，但只有第一次（processMedia）會回覆
  if (r.receipt) return recordReceipt({ assetId, groupId, raw: r.receipt, at, senderName });
  // 1:1 語音「午餐 120」→ 逐字稿走文字記帳（X2-6）
  if (mime.startsWith('audio/') && r.ocrText) return recordTextExpense({ groupId, text: r.ocrText, at, senderName, assetId });
  return null;
  });
}
