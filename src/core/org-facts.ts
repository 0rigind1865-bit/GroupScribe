import { getDb } from '@/db';
import { enabledModuleIds, isMissingModulesColumn, scopedModuleIds } from '@/org/module-ids';

// 私訊問群記時，管理員多看得到的公司資料：考勤打卡＋報帳。
// 只給「私訊」：群組裡的回答全群都看得到，「誰在哪、誰報了多少」不能讓一般成員問到。
// 誰算管理員：org_members（本人 LINE 帳號），且只給他被授權的模組（考勤管理員看不到報帳，反之亦然）。
// 守門測試（tests/answer-scope.test.ts）盯著：每個查詢都綁 org_id 或本人 line_user_id。

const PUNCH_DAYS = 14;
const EXPENSE_DAYS = 60;
const LIMIT = 300; // ponytail: 每類最多 300 行直接塞 prompt；公司大到不夠用再改成依問題篩

type Punch = { punched_at: string; type: 'in' | 'out'; location_name: string | null; employees: { display_name: string } | null };
type Expense = { spent_on: string; person_name: string | null; amount: number; category: string; project: string; vendor: string; kind?: string };

const hm = (iso: string) => new Date(iso).toLocaleString('sv', { timeZone: 'Asia/Taipei' }).slice(0, 16);

/** 打卡、報帳 → 給 AI 看的一行一筆（開頭的〔公司〕只有管好幾家時才加） */
export function formatFacts(org: string, punches: Punch[], expenses: Expense[]): string[] {
  const tag = org ? `〔${org}〕` : '';
  return [
    ...punches.map((p) => `${tag}打卡｜${hm(p.punched_at)}｜${p.employees?.display_name ?? '?'}｜${p.type === 'in' ? '上班' : '下班'}${p.location_name ? `｜地點：${p.location_name}` : ''}`),
    ...expenses.map((e) =>
      `${tag}${e.kind === 'income' ? '收入' : '報帳'}｜${e.spent_on}｜${e.person_name ?? '?'}｜$${e.amount}｜${e.category}${e.project ? `｜專案：${e.project}` : ''}${e.vendor ? `｜店家：${e.vendor}` : ''}`),
  ];
}

export async function adminFacts(lineUserId: string): Promise<string> {
  const db = getDb();
  const members = (cols: string) => db.from('org_members').select(cols).eq('line_user_id', lineUserId);
  const first = await members('org_id, role, modules');
  const rows = (isMissingModulesColumn(first.error) ? (await members('org_id, role')).data : first.data) as
    | { org_id: string; role: string; modules?: unknown }[]
    | null;
  if (!rows?.length) return '';

  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toLocaleDateString('sv', { timeZone: 'Asia/Taipei' });
  const lines = await Promise.all(
    rows.map(async (m) => {
      const [{ data: s }, { data: o }] = await Promise.all([
        db.from('org_settings').select('modules').eq('org_id', m.org_id).maybeSingle(),
        db.from('orgs').select('name').eq('id', m.org_id).maybeSingle(),
      ]);
      const mods = scopedModuleIds(enabledModuleIds(s?.modules ?? null), m.role, m.modules ?? null);
      const [punches, expenses] = await Promise.all([
        mods.includes('attend')
          ? db.from('punch_records').select('punched_at, type, location_name, employees(display_name)').eq('org_id', m.org_id)
              .gte('work_date', day(PUNCH_DAYS)).order('punched_at', { ascending: false }).limit(LIMIT)
          : { data: [] },
        mods.includes('expense')
          ? db.from('expenses').select('*').eq('org_id', m.org_id)
              .gte('spent_on', day(EXPENSE_DAYS)).order('spent_on', { ascending: false }).limit(LIMIT)
          : { data: [] },
      ]);
      return formatFacts(rows.length > 1 ? (o?.name ?? '') : '', (punches.data ?? []) as unknown as Punch[], (expenses.data ?? []) as Expense[]);
    }),
  );
  return lines.flat().join('\n');
}
