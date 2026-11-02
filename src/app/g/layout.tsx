// 個人端字級（globals.css .me-text）；contents：這層不佔版面，頁面的 sticky 與滿版照舊
export default function Layout({ children }: { children: React.ReactNode }) {
  return <div className="me-text contents">{children}</div>;
}
