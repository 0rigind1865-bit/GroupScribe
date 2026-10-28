import { NextRequest, NextResponse } from 'next/server';
import { redirectTo } from '@/http';
import { getDb } from '@/db';
import { forgetGroupOrg, sendJoinNotice } from '@/core/ingest';
import { gsAccess } from '@/org/orgs';

// 移轉群組（A5）：平台擁有者在群組頁的「移轉」下拉，把群搬到任一 org——改 groups.org_id，歸戶的唯一真相（K2）。
// 客戶不走這裡：改在群裡貼後台才看得到的綁定碼（core/ingest.ts bindByCode）。
// 舊的「群內連結＋token 就能認領」已拿掉：群裡誰都點得到連結，一般員工、合作公司的人都能搶先認領。
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const access = await gsAccess(req, form); // slug 來自表單 org＝目標組織
  if (access?.via !== 'platform') return NextResponse.json({ error: '沒有權限' }, { status: 403 });
  const groupId = String(form.get('group_id') ?? '').trim();
  if (!groupId) return NextResponse.json({ error: '缺 group_id' }, { status: 400 });
  const { data: cur } = await getDb().from('groups').select('org_id').eq('group_id', groupId).maybeSingle();

  const now = new Date().toISOString();
  const { error } = await getDb()
    .from('groups')
    .upsert({ group_id: groupId, org_id: access.org.id, claimed_at: now, updated_at: now }, { onConflict: 'group_id' });
  if (error) {
    console.error('認領失敗', groupId, error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
  forgetGroupOrg(groupId); // 下一則訊息立刻開始記錄，不等快取過期
  // 換了主人就發新主人的隱私告知：未認領時進群只發過綁定說明，這是這個群第一次被告知會被記錄
  if (cur?.org_id !== access.org.id && access.slug !== 'unclaimed') {
    await sendJoinNotice(groupId, access.org.id).catch((e) => console.error('認領後告知失敗', groupId, e));
  }

  const backRaw = String(form.get('back') ?? '');
  const back = backRaw.startsWith('/') && !backRaw.startsWith('//') ? backRaw : `${access.base}/groups?group=${encodeURIComponent(groupId)}&claimed=1`;
  return redirectTo(back);
}
