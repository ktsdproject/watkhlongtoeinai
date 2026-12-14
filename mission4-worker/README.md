# ภารกิจ 4 · เซิร์ฟเวอร์สถานะสด (Cloudflare Worker + Durable Object)

ฟรี · รองรับคนเปิดดูพร้อมกันหลายร้อยเครื่อง · ผู้ควบคุมกดแล้วทุกเครื่องเห็นทันที

## วิธี A — ผ่าน GitHub (ไม่ต้องลงโปรแกรม)
1. วางโฟลเดอร์ `mission4-worker` นี้ไว้ใน repo GitHub เดียวกับ index.html
2. เข้า dash.cloudflare.com → Workers & Pages → Create → **Import a repository** → เลือก repo
3. หน้าตั้งค่า: **Root directory** = `mission4-worker` · Deploy command = `npx wrangler deploy` → Deploy
4. เมื่อเสร็จ เข้า Worker `mission4-live` → Settings → **Variables and Secrets** → Add → Type = **Secret** · Name = `PIN` · Value = PIN ผู้ควบคุม → Deploy
5. คัดลอก URL ของ Worker (เช่น `https://mission4-live.xxxx.workers.dev`)

## วิธี B — คำสั่งในเครื่อง (ต้องมี Node.js 18+)
```
cd mission4-worker
npm install
npx wrangler login
npx wrangler secret put PIN
npx wrangler deploy
```

## ต่อกับหน้าเว็บ
ใน index.html ค้นคำว่า `M4_SERVER` แล้วใส่ URL ของ Worker:
```
window.M4_SERVER = 'https://mission4-live.xxxx.workers.dev';
```
(ปล่อย `M4_API` ไว้เป็นทางสำรอง — ถ้า M4_SERVER มีค่า ระบบจะใช้ Cloudflare)

## ตรวจว่าใช้ได้
เปิด `https://…workers.dev/state` ต้องเห็น `{"ok":true,...}`

## เปลี่ยน PIN
Settings → Variables and Secrets → แก้ `PIN` (มีผลทันที)
