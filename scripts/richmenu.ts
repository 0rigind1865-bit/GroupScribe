// 固定入口：群記聊天室下面的大按鈕（LINE 圖文選單），不用找連結、一按就打開。
// 只有一顆鈕、連到首頁：首頁會依身分分流，選單上不寫「打卡」——協力廠商不該知道考勤存在（src/org/surfaces.ts）。
//
// 用法：npx tsx scripts/richmenu.ts --preview 圖.png   只產圖，不碰 LINE
//       npx tsx scripts/richmenu.ts                   上傳並設成所有好友的預設選單（舊選單會換掉）
//       npx tsx scripts/richmenu.ts --remove          全部拿掉
import fs from 'node:fs';
import sharp from 'sharp';

for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
}

const API = 'https://api.line.me/v2/bot';
const W = 2500;
const H = 843; // LINE 規定的矮版尺寸：不擋聊天內容
const LABEL = '打開群記';

async function image() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <rect width="${W}" height="${H}" fill="#0f5c46"/>
    <text x="900" y="400" font-family="PingFang TC" font-size="300" font-weight="600" fill="#ffffff">${LABEL}</text>
    <text x="905" y="600" font-family="PingFang TC" font-size="110" fill="#c6ddd2">點這裡，看今天要做的事</text>
  </svg>`;
  const corners = Buffer.from('<svg width="520" height="520"><rect width="520" height="520" rx="110"/></svg>');
  const mark = await sharp('public/brand/mark-512.png')
    .resize(520, 520)
    .composite([{ input: corners, blend: 'dest-in' }])
    .png()
    .toBuffer();
  const png = await sharp(Buffer.from(svg))
    .composite([{ input: mark, left: 240, top: Math.round(H / 2 - 260) }])
    .png()
    .toBuffer();
  return new Uint8Array(png);
}

async function line(path: string, init: RequestInit = {}, base = API) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${process.env.LINE_CHANNEL_ACCESS_TOKEN}`, ...init.headers },
  });
  if (!res.ok) throw new Error(`LINE ${path} 失敗 ${res.status}：${await res.text()}`);
  return res.json();
}

async function removeAll(keep?: string) {
  const { richmenus } = await line('/richmenu/list');
  for (const m of richmenus) {
    if (m.richMenuId !== keep) await line(`/richmenu/${m.richMenuId}`, { method: 'DELETE' });
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--preview') {
    fs.writeFileSync(args[1] ?? 'richmenu.png', await image());
  } else if (args[0] === '--remove') {
    await line('/user/all/richmenu', { method: 'DELETE' }).catch(() => {}); // 沒設過預設會 404，沒關係
    await removeAll();
  } else {
    if (!process.env.LIFF_ID) throw new Error('.env.local 缺 LIFF_ID');
    const { richMenuId } = await line('/richmenu', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        size: { width: W, height: H },
        selected: true, // 預設打開，不用先點聊天室下面那條
        name: 'groupscribe-entry',
        chatBarText: LABEL,
        areas: [
          {
            bounds: { x: 0, y: 0, width: W, height: H },
            action: { type: 'uri', label: LABEL, uri: `https://liff.line.me/${process.env.LIFF_ID}?src=richmenu` },
          },
        ],
      }),
    });
    await line(`/richmenu/${richMenuId}/content`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: await image() }, 'https://api-data.line.me/v2/bot');
    await line(`/user/all/richmenu/${richMenuId}`, { method: 'POST' });
    await removeAll(richMenuId);
    console.log('完成：所有好友的聊天室下面都有「打開群記」', richMenuId);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
