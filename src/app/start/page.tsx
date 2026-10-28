import { cookies } from 'next/headers';
import { liffUser } from '@/core/liff';
import { surfaces } from '@/org/surfaces';
import { normalizeRefCode, REFERRAL, referrerByCode } from '@/org/referral';
import { BrandBar } from '@/app/ui/intro';

export const dynamic = 'force-dynamic';

// 自助註冊（商業計劃：客戶自己來，平台擁有者不介入）：LINE 登入 → 取名 → 免費方案建好 → 去邀 bot 進群。
// 只收一個欄位。slug 由系統產生（中文名稱做不出合法 slug，而且客戶不需要知道 slug 是什麼）。
export default async function StartPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; ref?: string }> }) {
  const { next, error, ref: refParam } = await searchParams;
  const uid = await liffUser();
  const safeNext = next && /^\/(?!\/)/.test(next) ? next : '';
  // 推薦碼：網址優先（/r/<碼> 導過來），沒有就看 30 天內點過的推薦連結留下的 cookie
  const refCode = normalizeRefCode(refParam) || normalizeRefCode((await cookies()).get(REFERRAL.cookie)?.value);
  const referrer = refCode ? await referrerByCode(refCode).catch(() => null) : null;
  const ref = referrer ? refCode : '';
  // 登入完回到這一頁時，推薦碼與回跳都要還在
  const backQs = new URLSearchParams();
  if (ref) backQs.set('ref', ref);
  if (safeNext) backQs.set('next', safeNext);
  const back = `/start${backQs.toString() ? `?${backQs}` : ''}`;
  const referred = referrer && (
    <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">
      <p className="font-medium">「{referrer.name}」推薦你使用群記</p>
      <p className="mt-1 text-xs">之後第一次升級付費方案，多送 {REFERRAL.rewardDays} 天。</p>
    </div>
  );

  if (!uid) {
    return (
      <main className="mx-auto max-w-md px-4 pb-6">
        <BrandBar />
        <div className="card space-y-4">
          <div>
            <p className="text-xs font-medium text-gray-500">GroupScribe</p>
            <h1 className="mt-1 text-xl font-semibold tracking-tight">免費建立你的組織</h1>
          </div>
          {referred}
          <ol className="space-y-2 text-sm text-gray-700">
            <li>1. 用 LINE 登入（你就是這個組織的管理員）</li>
            <li>2. 把 GroupScribe 官方帳號邀進你的 LINE 工作群</li>
            <li>3. 把後台的綁定碼貼到群裡，從那一刻開始自動整理行程與待辦</li>
          </ol>
          <a className="btn-primary w-full" href={`/api/auth/line?next=${encodeURIComponent(back)}`}>
            用 LINE 登入開始
          </a>
          <p className="text-xs text-gray-500">
            免費方案：1 個群、成員人數不限、不用綁卡。<a className="text-emerald-700 underline" href="/guide">看圖文教學</a>
          </p>
          <p className="text-xs text-amber-800">
            注意：LINE 規定一個群只能有一個官方帳號。群裡已經有其他機器人（打卡、客服等）的話，要先移出它，群記才進得去。
          </p>
          <p className="text-xs text-gray-500">
            登入即表示你同意 <a className="underline" href="/terms">服務條款</a> 與 <a className="underline" href="/privacy">隱私權政策</a>。
          </p>
        </div>
      </main>
    );
  }

  // 已經管理的地方：用 surfaces()（已照模組授權算好），不要寫死 /o/<slug>——只管考勤的人點進群組助理會 404
  // 名稱「考勤 · 公司名」：管兩家公司時才分得出哪一個（審查 F45）
  const orgs = (await surfaces()).list
    .filter((s) => s.role === 'admin' && s.slug)
    .map((s) => ({ key: s.key, name: s.orgName ? `${s.label} · ${s.orgName}` : s.label, href: `/go/${encodeURIComponent(s.key)}` }));

  return (
    <main className="mx-auto max-w-md px-4 pb-6">
        <BrandBar />
      <div className="card space-y-4">
        <div>
          <p className="text-xs font-medium text-gray-500">GroupScribe</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">建立組織</h1>
        </div>
        {orgs.length > 0 && (
          <div className="rounded-lg bg-gray-50 p-3 text-sm">
            <p className="mb-1 font-medium text-gray-700">你已經在管理這些地方</p>
            {orgs.map((o) => (
              <a key={o.key} className="block text-emerald-700 underline" href={o.href}>
                {o.name}
              </a>
            ))}
          </div>
        )}
        {referred}
        {error === 'name' && <p className="text-sm text-red-600">組織名稱請填 2～40 個字。</p>}
        {error === 'limit' && <p className="text-sm text-red-600">一個 LINE 帳號最多建立 3 個組織。</p>}
        <form action="/api/org/create" method="post" className="space-y-3">
          {safeNext && <input type="hidden" name="next" value={safeNext} />}
          {ref && <input type="hidden" name="ref" value={ref} />}
          <label className="label block">
            組織名稱（公司或團隊的名字）
            <input className="input mt-1 block w-full" name="name" required minLength={2} maxLength={40} placeholder="例如：宏達工程" autoFocus />
          </label>
          <button className="btn-primary w-full">建立（免費方案，1 個群）</button>
          <p className="text-xs text-gray-500">
            建立即表示你代表此組織同意 <a className="underline" href="/terms">服務條款</a> 與 <a className="underline" href="/privacy">隱私權政策</a>。
          </p>
        </form>
        <p className="text-xs text-gray-500">建好後，把 GroupScribe 官方帳號邀進你的 LINE 群，再把後台「群組」頁的綁定碼貼到群裡。</p>
      </div>
    </main>
  );
}
