'use client';

import { useEffect, useRef, useState } from 'react';

// 打卡專區：地圖 + 定位狀態 + 兩顆大按鈕（版面對齊文輝考勤系統的儀表板）。
//
// client component 的理由：navigator.geolocation 與 Leaflet 都是瀏覽器 API，無伺服端替代。
// Leaflet 走 CDN 不進 npm——比照 g/liff-init.tsx 載 LINE SDK 的慣例（極簡依賴原則）。
//
// ⚠ 硬需求：地圖失敗不能擋住打卡。CDN 掛掉、LINE webview 擋外部 script、使用者拒絕定位，
// 三種情況都只降級掉地圖區塊，狀態列與按鈕照常運作，退回「按鈕按下才定位」的行為。
// 員工打不了卡是生產事故，地圖只是輔助。
declare global {
  interface Window {
    L: any;
  }
}

export type PunchLocation = { name: string; lat: number; lng: number; radius: number };

export type PunchLabels = {
  punchIn: string;
  punchOut: string;
  locating: string;
  geoUnsupported: string;
  geoDenied: string;
  geoFailed: string;
  geoFailedHint: string;
  geoHelpIos: string; // 一行一步
  geoHelpAndroid: string; // 一行一步
  geoRetry: string;
  inRange: string; // 含 {name}
  outOfRange: string;
  outOfRangeNear: string; // 含 {name}、{m}
  locatingStatus: string;
};

const LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
const LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';

// 與伺服端 src/attend/util.ts 的 distanceMeters 同一條公式（權威判定仍在伺服端，
// 這裡只為了在按下按鈕前就告訴使用者「你不在範圍內」，省一次來回）
function distance(lat1: number, lng1: number, lat2: number, lng2: number) {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// next：今天下一步該打哪一張卡（最後一筆是上班 → 下班）。實心主鈕跟著它走——
// 晚上下班打開頁面，最顯眼的若還是「上班」，趕時間就會按錯、多一筆上班卡（審查 F21）。
export function PunchPanel({ locations, labels, next = 'in' }: { locations: PunchLocation[]; labels: PunchLabels; next?: 'in' | 'out' }) {
  const [busy, setBusy] = useState<'in' | 'out' | null>(null);
  const [err, setErr] = useState('');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [geoProblem, setGeoProblem] = useState<'denied' | 'failed' | null>(null);
  const [mapFailed, setMapFailed] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const mapEl = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);

  // 定位：一次取得供地圖與打卡共用（原本地圖與按鈕各要一次權限提示）
  useEffect(() => {
    if (!navigator.geolocation) return;
    const id = navigator.geolocation.watchPosition(
      (p) => {
        setCoords({ lat: p.coords.latitude, lng: p.coords.longitude });
        setGeoProblem(null);
      },
      // 失敗要當場說：原本靜默，狀態列永遠停在「定位中…」（審查 F39）
      (e) => setGeoProblem(e.code === e.PERMISSION_DENIED ? 'denied' : 'failed'),
      { enableHighAccuracy: true, maximumAge: 30000, timeout: 15000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, []);

  // 打卡是整頁 POST：按「上一頁」回來時瀏覽器可能從快取還原畫面，busy 還是送出前那一刻的值——
  // 兩顆鈕停在轉圈、按不下去。還原時解鎖（現在有轉圈，卡住會比以前只剩文字更明顯）
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => e.persisted && setBusy(null);
    addEventListener('pageshow', onShow);
    return () => removeEventListener('pageshow', onShow);
  }, []);

  // Leaflet：CDN 載入。三個踩過的坑，缺一個地圖就是壞的：
  //   1. 容器必須先有尺寸——初始若是 display:none，L.map() 會在 0×0 上算格線，
  //      之後補 invalidateSize() 也常常來不及。所以容器一開始就佔位，只有「確定失敗」才隱藏。
  //   2. CSS 必須先到——Leaflet 的 tile 定位全靠它的 stylesheet，CSS 晚於 JS 抵達時
  //      所有 tile 會疊在左上角（看起來就是「地圖破圖」）。所以等 CSS onload 才 boot。
  //   3. script 已在 DOM 裡時不能只掛 'load'——已載完的 script 不會再觸發，
  //      換頁回來就永遠 boot 不了。要先檢查 window.L。
  useEffect(() => {
    if (!mapEl.current || mapRef.current) return;
    let cancelled = false;

    const boot = () => {
      if (cancelled) return;
      try {
        const L = window.L;
        if (!L || !mapEl.current) return;
        const map = L.map(mapEl.current, { attributionControl: false }).setView([25.033, 121.5654], 13);
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map);
        const group: any[] = [];
        for (const loc of locations) {
          const c = L.circle([loc.lat, loc.lng], { color: '#dc2626', fillColor: '#ef4444', fillOpacity: 0.2, radius: loc.radius })
            .addTo(map)
            .bindPopup(`${loc.name}（${loc.radius}m）`);
          group.push(c);
        }
        // 沒有使用者位置時，先把視野框在所有打卡地點上（比預設的台北市中心有用）
        if (group.length) map.fitBounds(L.featureGroup(group).getBounds().pad(0.3));
        mapRef.current = map;
        // 容器可能還在 layout 中（LIFF webview 尤其慢）：連補三次，成本可忽略
        for (const d of [0, 200, 600]) setTimeout(() => !cancelled && map.invalidateSize(), d);
      } catch {
        setMapFailed(true);
      }
    };

    // CSS：已在就直接用，否則等 onload（Leaflet 的定位全靠它）
    const cssReady = new Promise<void>((resolve) => {
      const existing = document.getElementById('leaflet-css') as HTMLLinkElement | null;
      if (existing) return existing.dataset.loaded ? resolve() : existing.addEventListener('load', () => resolve());
      const link = document.createElement('link');
      link.id = 'leaflet-css';
      link.rel = 'stylesheet';
      link.href = LEAFLET_CSS;
      link.onload = () => {
        link.dataset.loaded = '1';
        resolve();
      };
      link.onerror = () => resolve(); // CSS 掛了仍試著畫，至少有 tile
      document.head.appendChild(link);
    });

    // JS：window.L 已存在＝載完了（不能只靠 'load' 事件，已載完的 script 不再觸發）
    const jsReady = new Promise<boolean>((resolve) => {
      if (window.L) return resolve(true);
      const existing = document.getElementById('leaflet-js');
      if (existing) {
        existing.addEventListener('load', () => resolve(true));
        existing.addEventListener('error', () => resolve(false));
        return;
      }
      const s = document.createElement('script');
      s.id = 'leaflet-js';
      s.src = LEAFLET_JS;
      s.onload = () => resolve(true);
      s.onerror = () => resolve(false); // CDN 掛掉：地圖沒了，打卡照常
      document.head.appendChild(s);
    });

    Promise.all([cssReady, jsReady]).then(([, ok]) => (ok ? boot() : setMapFailed(true)));

    // 防呆：5 秒還沒畫出來（CDN 極慢、webview 靜默擋下…）就把容器收掉，
    // 不留一塊解釋不了的灰底給員工看。打卡按鈕本來就不依賴地圖。
    const giveUp = setTimeout(() => !mapRef.current && setMapFailed(true), 5000);
    return () => {
      cancelled = true;
      clearTimeout(giveUp);
    };
  }, [locations]);

  // 位置變動 → 移動 marker 與視野
  useEffect(() => {
    if (!coords || !mapRef.current) return;
    const L = window.L;
    if (!markerRef.current) {
      markerRef.current = L.marker([coords.lat, coords.lng]).addTo(mapRef.current);
      mapRef.current.setView([coords.lat, coords.lng], 17);
    } else {
      markerRef.current.setLatLng([coords.lat, coords.lng]);
    }
  }, [coords]);

  const hit = coords ? locations.find((l) => distance(coords.lat, coords.lng, l.lat, l.lng) <= l.radius) : null;
  // 不在範圍時告訴他最近的地點還差多遠，而不是一串座標（審查 F39）
  const near = coords && !hit && locations.length
    ? locations
        .map((l) => ({ name: l.name, m: Math.max(0, Math.round(distance(coords.lat, coords.lng, l.lat, l.lng) - l.radius)) }))
        .sort((a, b) => a.m - b.m)[0]
    : null;
  // 擋：公司還沒設地點（伺服端一定拒絕，頁面上方已有提示）、或已定位且確定不在任何範圍內；還沒定位到不擋（讓伺服端判定）
  const blocked = locations.length === 0 || (!!coords && !hit);

  function submit(type: 'in' | 'out', lat: number, lng: number) {
    const f = formRef.current!;
    (f.elements.namedItem('type') as HTMLInputElement).value = type;
    (f.elements.namedItem('lat') as HTMLInputElement).value = String(lat);
    (f.elements.namedItem('lng') as HTMLInputElement).value = String(lng);
    f.submit();
  }

  function punch(type: 'in' | 'out') {
    if (busy) return;
    setErr('');
    if (coords) {
      setBusy(type);
      submit(type, coords.lat, coords.lng);
      return;
    }
    // 還沒定位到（watchPosition 尚未回應或被拒）：按下才要一次，並顯示原因
    if (!navigator.geolocation) {
      setErr(labels.geoUnsupported);
      return;
    }
    setBusy(type);
    navigator.geolocation.getCurrentPosition(
      (p) => submit(type, p.coords.latitude, p.coords.longitude),
      (e) => {
        setBusy(null);
        setGeoProblem(e.code === e.PERMISSION_DENIED ? 'denied' : 'failed');
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  return (
    <section className="card">
      <form ref={formRef} action="/api/attend/punch" method="post" className="hidden">
        <input type="hidden" name="type" />
        <input type="hidden" name="lat" />
        <input type="hidden" name="lng" />
      </form>

      {/* 地圖容器：一開始就佔位（Leaflet 需要真實尺寸才算得出格線）；
          只有「確定載不起來」才收掉，不留空白。
          isolate：Leaflet 的圖層 z-index 400～1000 會壓過身分列抽屜（40）、語言選單與底部膠囊，自成一層就不會（最後審查） */}
      <div
        ref={mapEl}
        className={mapFailed ? 'hidden' : 'isolate mb-3 h-56 w-full overflow-hidden rounded-lg bg-gray-100'}
      />

      <div className="mb-3 rounded-lg bg-gray-50 p-2 text-xs">
        {coords ? (
          <span className={hit ? 'font-bold text-emerald-700' : 'font-bold text-red-600'}>
            {hit
              ? labels.inRange.replace('{name}', hit.name)
              : near
                ? labels.outOfRangeNear.replace('{name}', near.name).replace('{m}', String(near.m))
                : labels.outOfRange}
          </span>
        ) : geoProblem ? (
          <span className="font-bold text-red-600">{geoProblem === 'denied' ? labels.geoDenied : labels.geoFailed}</span>
        ) : (
          <span className="text-gray-500">{labels.locatingStatus}</span>
        )}
      </div>

      {/* 只說「請允許定位」長輩不會改：直接列出這支手機的步驟（geoProblem 只在瀏覽器裡才有值，這裡讀得到 navigator）。
          擋在按鈕前面：沒定位打不了卡，這時候最該看的就是這段 */}
      {geoProblem && !coords && (
        <div className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {geoProblem === 'denied' ? (
            <ol className="list-decimal space-y-1.5 pl-5">
              {(/iPhone|iPad|iPod/.test(navigator.userAgent) ? labels.geoHelpIos : labels.geoHelpAndroid).split('\n').map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          ) : (
            <p>{labels.geoFailedHint}</p>
          )}
          <button type="button" onClick={() => location.reload()} className="btn mt-3 w-full">
            {labels.geoRetry}
          </button>
        </div>
      )}

      {/* 定位（最長 15 秒）到送出完成前都是 busy：按鈕裡轉圈。f.submit() 不觸發 submit 事件，
          全站的 is-submitting 轉圈抓不到這裡，所以自己畫；spinner 用 currentColor，跟著按鈕字色。
          按下的那顆不跟著 disabled 變半透明（opacity-100 蓋過 .btn 的 disabled 樣式）：半透明看起來像「按不下去」 */}
      {/* 兩顆一直並排：地圖＋兩顆鈕一起留在首屏。whitespace-normal：越南文等較長的字可以換行，不會撐破 */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => punch('in')}
          disabled={!!busy || blocked}
          aria-busy={busy === 'in'}
          className={`${next === 'in' ? 'btn-primary' : 'btn'} min-h-[72px] py-3 text-base font-bold whitespace-normal sm:text-lg ${busy === 'in' ? 'opacity-100' : 'disabled:opacity-50'}`}
        >
          {busy === 'in' ? <span className="spinner" aria-hidden="true" /> : <DoorIcon dir="in" />}
          {busy === 'in' ? labels.locating : labels.punchIn}
        </button>
        <button
          type="button"
          onClick={() => punch('out')}
          disabled={!!busy || blocked}
          aria-busy={busy === 'out'}
          className={`${next === 'out' ? 'btn-primary' : 'btn'} min-h-[72px] py-3 text-base font-bold whitespace-normal sm:text-lg ${busy === 'out' ? 'opacity-100' : 'disabled:opacity-50'}`}
        >
          {busy === 'out' ? <span className="spinner" aria-hidden="true" /> : <DoorIcon dir="out" />}
          {busy === 'out' ? labels.locating : labels.punchOut}
        </button>
      </div>
      {err && <p className="mt-2 text-sm text-red-600">{err}</p>}
    </section>
  );
}

/** 上班＝箭頭走進門、下班＝箭頭走出門（設計畫布回饋：原本的圖示不直覺） */
function DoorIcon({ dir }: { dir: 'in' | 'out' }) {
  return (
    <svg viewBox="0 0 24 24" className="h-5 w-5 flex-none" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {dir === 'in' ? (
        <>
          <path d="M14 4h4a2 2 0 012 2v12a2 2 0 01-2 2h-4" />
          <path d="M9 16l4-4-4-4" />
          <path d="M13 12H3" />
        </>
      ) : (
        <>
          <path d="M10 4H6a2 2 0 00-2 2v12a2 2 0 002 2h4" />
          <path d="M16 16l4-4-4-4" />
          <path d="M20 12H9" />
        </>
      )}
    </svg>
  );
}
