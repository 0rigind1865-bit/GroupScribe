import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getDb } from '@/db';
import { verifyClaimToken } from '@/core/liff';
import { isPlatformOwner } from '@/org/orgs';
import { BrandBar, DemoSection, FaqSection, FlowSection, LegalFooter, StepsSection, TrustSection } from '@/app/ui/intro';

export const dynamic = 'force-dynamic';

// LINE 在群裡貼連結時會抓這組 og 資料畫預覽卡（標題＋圖），群成員第一眼就看得到是群記
export async function generateMetadata({ params }: { params: Promise<{ groupId: string }> }): Promise<Metadata> {
  const { groupId } = await params;
  const { data } = await getDb().from('groups').select('name').eq('group_id', groupId).maybeSingle();
  const title = data?.name ? `「${data.name}」的群記` : '這個群的群記';
  const description = '群記：群裡講過的，都記得。點開了解，管理員貼上綁定碼就開始。';
  return { title, description, openGraph: { title: `${title} · 群記`, description, images: ['/brand/og.png'] } };
}

// 認領頁（商業計劃 A5）：bot 進群後貼的連結會到這裡。現在只是說明頁，不能在這裡認領——
// 群裡誰都點得到連結（一般員工、合作公司的人），先按先得會被亂認領。改成管理員在後台拿綁定碼貼到群裡（core/ingest.ts bindByCode）。
// 平台擁有者例外：仍可在這裡把群移到任一公司（同群組頁的「移轉」）。
//
// 版面：上半是「這個群要做什麼」的動作卡，下半是服務介紹（與官方網站 /about 共用）。
export default async function ClaimPage({
  params,
  searchParams,
}: {
  params: Promise<{ groupId: string }>;
  searchParams: Promise<{ t?: string }>;
}) {
  const { groupId } = await params;
  const { t } = await searchParams;
  if (!verifyClaimToken(groupId, t)) notFound();

  const owner = await isPlatformOwner();
  const db = getDb();
  const [{ data: g }, { data: unc }] = await Promise.all([
    db.from('groups').select('name, org_id, orgs(slug, name)').eq('group_id', groupId).maybeSingle(),
    db.from('orgs').select('id').eq('slug', 'unclaimed').maybeSingle(),
  ]);
  const cur = (g as { name?: string | null; org_id?: string; orgs?: { slug?: string; name?: string } | null } | null) ?? null;
  const claimedBy = cur && unc && cur.org_id !== unc.id ? cur.orgs : null;
  const orgs = owner ? (((await db.from('orgs').select('slug, name').neq('slug', 'unclaimed').order('name')).data ?? []) as { slug: string; name: string }[]) : [];
  const groupName = cur?.name ?? groupId;

  return (
    <div className="mx-auto max-w-md pb-8">
      <BrandBar />
      <main className="px-4">
      <div className="card space-y-4 rounded-2xl">
        <div>
          <p className="text-xs font-medium text-gray-500">群記</p>
          <h1 className="mt-1 text-xl font-semibold tracking-tight">{groupName}</h1>
          {!claimedBy && <p className="mt-1 text-sm text-gray-600">群記已經在這個群裡，但還沒綁定公司，所以還沒開始記錄。</p>}
        </div>

        {claimedBy ? (
          <p className="text-sm text-gray-700">
            這個群已由 <strong>{claimedBy.name}</strong> 管理。
          </p>
        ) : owner ? (
          <form action="/api/group/claim" method="post" className="space-y-3">
            <input type="hidden" name="group_id" value={groupId} />
            <label className="label block">
              平台擁有者：移到哪個公司
              <select className="input mt-1 block w-full" name="org" defaultValue={orgs[0]?.slug}>
                {orgs.map((o) => (
                  <option key={o.slug} value={o.slug}>
                    {o.name}
                  </option>
                ))}
              </select>
            </label>
            <button className="btn-primary w-full">移到這家公司</button>
          </form>
        ) : (
          <>
            <ol className="list-decimal space-y-1 pl-5 text-sm text-gray-700">
              <li>公司管理員登入群記後台，打開「群組」頁。</li>
              <li>複製「綁定群記 ＸＸＸＸＸＸＸＸ」那一段。</li>
              <li>貼到這個群，群記就會開始記錄。</li>
            </ol>
            <a className="btn-primary h-11 w-full text-base" href="/api/auth/line">
              用 LINE 登入後台
            </a>
            <a className="btn w-full" href="/start">
              還沒有公司？免費建立
            </a>
            <p className="text-xs text-gray-500">不是管理員？不用做任何事，綁定後你就能在 LINE 裡看到整理結果。</p>
          </>
        )}
      </div>

      <div className="mt-10 space-y-10">
        <DemoSection title="群記會幫這個群做什麼" />
        <FlowSection />
        <StepsSection />
        <TrustSection />
        <FaqSection />
        <a className="block text-center text-sm text-emerald-700 underline" href="/about">
          後台功能、打卡與薪資、方案 →
        </a>
      </div>
      </main>
      <LegalFooter />
    </div>
  );
}
