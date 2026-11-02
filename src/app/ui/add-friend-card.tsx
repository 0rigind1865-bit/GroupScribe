import { isBotFriend, liffUser } from '@/core/liff';
import type { MsgKey } from '@/attend/i18n';

// 固定入口的最後一哩：只有好友看得到聊天室下面的圖文選單（scripts/richmenu.ts），群裡的連結又會被沖走。
// 沒設 LINE_BOT_BASIC_ID 或已經是好友就不畫。放在頁面最下面：這是提示，不跟打卡、待辦搶第一屏。
export async function AddFriendCard({ tt, className = '' }: { tt: (key: MsgKey) => string; className?: string }) {
  const id = process.env.LINE_BOT_BASIC_ID?.trim().replace(/^@/, '');
  const uid = await liffUser();
  if (!id || !uid || (await isBotFriend(uid))) return null;
  return (
    <section className={`card space-y-2 ${className}`}>
      <h2 className="card-title">{tt('FRIEND_TITLE')}</h2>
      <p className="text-sm text-gray-600">{tt('FRIEND_DESC')}</p>
      <a className="btn w-full" href={`https://line.me/R/ti/p/@${encodeURIComponent(id)}`}>
        {tt('FRIEND_BTN')}
      </a>
    </section>
  );
}
