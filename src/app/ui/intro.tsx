import { IntroDemo } from './intro-demo';
import { PLAN_LIMITS, planLines, planPrice, PUBLIC_PLANS } from '@/org/plans';
import { AskMock, FilesMock, PayrollMock, PunchMock, Shot } from './intro-mocks';

// 官方網站（/about）與群內說明頁（/claim）共用的介紹區塊。純靜態，唯一的互動在 IntroDemo。
// 捲動動畫全部是 CSS（globals.css 的 .reveal / .flow-line，animation-timeline: view()）：
// 不支援的瀏覽器直接顯示內容，只是沒有動畫——不會出現「捲到了卻是空白」。

const Eyebrow = ({ children }: { children: React.ReactNode }) => (
  <p className="mb-1 text-xs font-semibold tracking-widest text-emerald-700">{children}</p>
);

// link=false：首頁身分選單用——越南員工誤點品牌會掉進全中文的行銷頁（T10 第 1 輪）
export function BrandBar({ right, link = true }: { right?: React.ReactNode; link?: boolean }) {
  const mark = (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/brand/mark-512.png" alt="" className="h-9 w-9 rounded-xl" />
      <span className="leading-tight">
        <span className="block text-base font-semibold tracking-tight">群記</span>
        <span className="block text-[10px] font-medium tracking-widest text-gray-500">GROUPSCRIBE</span>
      </span>
    </>
  );
  return (
    <header className="flex items-center gap-2.5 px-4 py-3">
      {link ? (
        <a href="/about" className="flex items-center gap-2.5">
          {mark}
        </a>
      ) : (
        <span className="flex items-center gap-2.5">{mark}</span>
      )}
      {right && <div className="ml-auto">{right}</div>}
    </header>
  );
}

export function DemoSection({ title = '點一下，看它怎麼整理' }: { title?: string }) {
  return (
    // 不加 .reveal：它的 transform 會讓示範裡 fixed 定位的「跳過」按鈕跑出畫面（示範本身已有進場動畫）
    <section id="demo" className="scroll-mt-4">
      <h2 className="mb-3 text-lg font-semibold tracking-tight">{title}</h2>
      <IntroDemo />
    </section>
  );
}

const STEPS = [
  { t: '把群記邀進 LINE 工作群', d: '跟邀朋友進群一樣。它會發一次說明，之後就安靜記錄。' },
  { t: '管理員貼上綁定碼', d: '從後台複製綁定碼貼到群裡，這個群就歸你的公司管理。碼只有管理員拿得到，別人綁不走。' },
  { t: '照常講話，其餘自動發生', d: '行程、待辦、公告自動整理好，你在「把關」確認，全員在 LINE 裡就看得到。' },
];

export function StepsSection() {
  return (
    <section className="reveal">
      <h2 className="mb-3 text-lg font-semibold tracking-tight">三步開始</h2>
      <p className="-mt-2 mb-3 text-sm"><a className="text-emerald-700 underline" href="/guide">看圖文教學</a></p>
      <ol className="space-y-3">
        {STEPS.map((s, i) => (
          <li key={s.t} className="flex gap-3">
            <span className="grid h-7 w-7 flex-none place-items-center rounded-full bg-emerald-600 text-sm font-semibold text-white">
              {i + 1}
            </span>
            <span>
              <span className="block font-semibold">{s.t}</span>
              <span className="block text-sm text-gray-600">{s.d}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const TRUST = [
  { t: '不在群裡說話', d: '進群說明一次後就安靜。只有被 @ 才回答，不刷版、不通知全群。' },
  { t: '你按確認才算數', d: 'AI 整理的每一筆都附上原話，錯了一鍵忽略，它不會再犯。' },
  { t: '收回就刪除', d: '在 LINE 收回的訊息，對應的紀錄、索引與檔案一併刪除。' },
  { t: '只看得到自己的群', d: '群成員只看得到自己所在群的整理，退群立刻失去存取。' },
];

export function TrustSection() {
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold tracking-tight">為什麼可以放心</h2>
      <div className="grid grid-cols-2 gap-2.5">
        {TRUST.map((x) => (
          <div key={x.t} className="reveal rounded-xl border border-gray-200 bg-white p-3">
            <p className="text-sm font-semibold">{x.t}</p>
            <p className="mt-1 text-xs leading-relaxed text-gray-600">{x.d}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

// ── 整理到哪裡：捲動敘事版在 intro-flow.tsx（client）──
export { FlowSection } from './intro-flow';

// ── 功能巡禮：每個功能一段文字配一支小手機 ──
const FEATURES = [
  { t: '今天', d: '打開就知道今天要做什麼：跨好幾個群的行程與到期待辦排在同一條時間線，逾期的標紅，要你處理的放最上面。', mock: <Shot src="/shots/site-today.webp" alt="今天頁：待確認提醒與日期時間線" /> },
  { t: '把關', d: 'AI 整理的東西先到這裡排隊。每張卡片上面是原話、下面是整理結果：對就確認，錯就修改，不是就忽略——它會記住，不再犯。', mock: <Shot src="/shots/site-inbox.webp" alt="把關頁：每張卡附上原話與確認按鈕" /> },
  { t: '行程', d: '清單、月、週、日四種看法。有時間的行程自動排進時間軸，遠期的行程用清單一次看完；綠色已確認、琥珀待確認。', mock: <Shot src="/shots/site-calendar.webp" alt="行程的清單看法" /> },
  { t: '待辦', d: '每件事都有負責人與期限。待確認的獨立一區；點圈圈就完成，群成員也能在 LINE 裡自己按完成。', mock: <Shot src="/shots/site-tasks.webp" alt="待辦頁：待確認區與進行中清單" /> },
  { t: '公告／決議', d: '「以後估價單一律副本給會計」這種拍板的規則，自動整理成公告，不會沉進訊息海裡。', mock: <Shot src="/shots/site-notes.webp" alt="公告與決議頁" /> },
  { t: '檔案', d: '群裡傳的報價單、照片、PDF、語音都自動辨識文字，依專案歸類。之後搜「估價單」就找得到。', mock: <FilesMock /> },
  { t: '@群記 問答', d: '忘了？在群裡 @群記 問就好。它會回答，並告訴你是誰、哪天、在哪一則說的；查不到就直說查不到。', mock: <AskMock /> },
];

export function FeaturesSection() {
  return (
    <section>
      <div className="reveal">
        <Eyebrow>管理後台</Eyebrow>
        <h2 className="mb-1 text-lg font-semibold tracking-tight">整理好的東西，都在這裡</h2>
        <p className="mb-6 text-sm text-gray-600">手機、電腦都能用。下面是真實畫面（示範資料）。另外還有群組管理、聊天記錄匯入。</p>
      </div>
      <div className="space-y-12">
        {FEATURES.map((f, i) => (
          <div key={f.t} className={`reveal flex flex-col gap-4 md:items-center ${i % 2 ? 'md:flex-row-reverse' : 'md:flex-row'}`}>
            <div className="md:flex-1">
              <h3 className="text-base font-semibold">{f.t}</h3>
              <p className="mt-1 text-sm leading-relaxed text-gray-600">{f.d}</p>
            </div>
            <div className="md:flex-1">{f.mock}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

export function MemberSection() {
  return (
    <section className="reveal flex flex-col gap-4">
      <div>
        <Eyebrow>群組成員</Eyebrow>
        <h2 className="mb-1 text-lg font-semibold tracking-tight">成員不用裝 App、不用註冊</h2>
        <p className="text-sm leading-relaxed text-gray-600">
          在 LINE 裡點一下就看得到自己群的行程、待辦、公告和檔案，「我的待辦」放最上面。最清楚狀況的人可以順手確認或修正 AI 整理的內容，也可以自己打開每天早上的私訊提醒。
        </p>
      </div>
      <Shot src="/shots/site-member.webp" alt="成員在 LINE 裡看到的畫面：待確認提醒與我的待辦" />
    </section>
  );
}

const ATTEND = [
  { t: 'GPS 打卡', d: '員工在 LINE 裡按一下打卡，伺服器確認人在公司設定的範圍內。' },
  { t: '補卡申請與審核', d: '忘了打卡就線上申請，主管核准後才算數，不會混進工時。' },
  { t: '五種語言', d: '中文、英文、日文、越南文、印尼文，外籍同事也看得懂。' },
  { t: '薪資自動計算', d: '內建台灣勞基法：平日、休息日、例假日、國定假日加班費與休息時段自動算。' },
  { t: '月結與報表', d: '結算後金額鎖定，改規則不影響已結算月份；一鍵匯出 CSV 給會計。' },
];

export function AttendSection() {
  return (
    <section>
      <div className="reveal">
        <Eyebrow>考勤模組 · 加購</Eyebrow>
        <h2 className="mb-1 text-lg font-semibold tracking-tight">打卡與薪資，也在 LINE 裡完成</h2>
        <p className="mb-5 text-sm text-gray-600">同一個 LINE 帳號，員工打卡、主管審核、月底算薪一次搞定。</p>
      </div>
      <div className="reveal grid gap-6 md:grid-cols-2 md:items-start">
        <PunchMock />
        <PayrollMock />
      </div>
      <ul className="mt-6 space-y-3">
        {ATTEND.map((x) => (
          <li key={x.t} className="reveal flex gap-3">
            <span className="mt-1.5 h-2 w-2 flex-none rounded-full bg-emerald-500" />
            <span>
              <span className="block text-sm font-semibold">{x.t}</span>
              <span className="block text-sm text-gray-600">{x.d}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// 方案內容與價格從 src/org/plans.ts 產生（原本這裡寫死一份，Team 還寫了「考勤」——考勤是加購，不在任何方案裡）
const PLANS = PUBLIC_PLANS.map((id) => ({ n: PLAN_LIMITS[id].label, p: planPrice(id).replace(' / ', '/'), d: planLines(id).join(' · ') }));

export function PlansSection() {
  return (
    <section className="reveal">
      <h2 className="mb-1 text-lg font-semibold tracking-tight">方案</h2>
      <p className="mb-3 text-sm text-gray-600">群組成員永遠免費，不用註冊、不用裝 App。考勤模組另外加購。</p>
      <div className="space-y-2">
        {PLANS.map((x) => (
          <div key={x.n} className="flex items-center gap-3 rounded-xl border border-gray-200 bg-white px-3 py-2.5">
            <span className="w-16 text-xs font-medium text-gray-500">{x.n}</span>
            <span className="flex-1 text-sm">{x.d}</span>
            <span className="text-sm font-semibold">{x.p}</span>
          </div>
        ))}
      </div>
    </section>
  );
}

const FAQ = [
  {
    q: '群裡已經有其他機器人，可以用嗎？',
    a: 'LINE 規定一個群只能有一個官方帳號。要先把原本的機器人移出，群記才進得去。',
  },
  { q: '群記會在群裡說話嗎？', a: '只在剛進群時說明一次，以及有人 @群記 提問時回答。其餘時間完全安靜。' },
  {
    q: '跟 LINE 內建的聊天摘要有什麼不同？',
    a: '群記會把一句話變成有負責人、有期限的待辦，跨好幾個群一起看今天要做什麼，而且每一筆都能點回原話、經你確認才定案。',
  },
  { q: '資料存在哪裡？怎麼刪除？', a: '存在加密傳輸的雲端資料庫。管理員可以一鍵刪除整個群的資料；把群記移出群組就停止記錄。' },
  { q: '沒綁定會怎樣？', a: '綁定前群記不記錄任何訊息。7 天內沒綁定，它會自動離開群組。' },
  { q: '群裡有其他公司的人，會被搶走嗎？', a: '不會。綁定碼只在你的後台看得到，群裡其他人拿不到。已經綁定的群也不能被別家公司再綁走。其他公司的人一樣能在 LINE 裡看這個群的整理結果。' },
];

export function FaqSection() {
  return (
    <section className="reveal">
      <h2 className="mb-3 text-lg font-semibold tracking-tight">常見問題</h2>
      <div className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
        {FAQ.map((x) => (
          <details key={x.q} className="group px-3 py-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
              <span className="flex-1">{x.q}</span>
              <span className="text-gray-400 transition-transform group-open:rotate-45">＋</span>
            </summary>
            <p className="mt-2 text-sm leading-relaxed text-gray-600">{x.a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export function LegalFooter() {
  return (
    <footer className="mt-10 flex flex-wrap justify-center gap-x-4 gap-y-1 pb-4 text-xs text-gray-500">
      <a className="underline" href="/terms">服務條款</a>
      <a className="underline" href="/privacy">隱私權政策</a>
      <a className="underline" href="/login">登入</a>
    </footer>
  );
}
