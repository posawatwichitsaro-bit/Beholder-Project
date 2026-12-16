# เปิดโต๊ะให้เพื่อนเล่นผ่านอินเทอร์เน็ต (Tailscale Funnel · ฟรี)

ใช้ Tailscale ตัวที่สองที่รันใน Docker แยกจาก Tailscale ที่ติดตั้งบน Windows (ของที่ทำงานใช้ต่อได้ตามเดิม)

## ตั้งครั้งแรก

1. สมัคร Tailscale บัญชีส่วนตัว แล้วสร้าง Auth key ที่ Admin › Settings › Keys
2. ในหน้า Admin › DNS กด **Enable HTTPS** (Funnel ต้องใช้ใบรับรอง)
3. สร้างไฟล์ `.env` ข้าง `compose.yaml` (ไฟล์นี้ไม่เข้า git):

   ```
   TS_AUTHKEY=tskey-...
   BEHOLDER_PUBLIC_ORIGIN=https://beholder.<tailnet>.ts.net
   ```

4. เปิดทั้งชุด:

   ```powershell
   docker compose -p project --profile tailscale up -d --build --wait
   docker compose -p project exec tailscale tailscale funnel status
   ```

## ใช้งาน

- ทุกคน (รวม DM) เปิด `https://beholder.<tailnet>.ts.net` แล้วคัดลอกลิงก์เชิญจากหน้านั้น
- เมื่อตั้ง `BEHOLDER_PUBLIC_ORIGIN` แล้ว การเข้าทาง `http://localhost:3000` จะโดนปฏิเสธ (Origin ไม่ตรง)
- เปิดโต๊ะได้หลายที่อยู่พร้อมกัน (เช่นโดเมนของตัวเองผ่าน Cloudflare Tunnel และลิงก์ Tailscale) ด้วยการคั่นด้วยจุลภาค: `BEHOLDER_PUBLIC_ORIGIN=https://table.example.com,https://beholder.<tailnet>.ts.net`
- ทุก service ตั้ง `restart: unless-stopped` จึงกลับมาเองหลังรีบูต ถ้า Docker Desktop เปิดตอน login
- **สำรองข้อมูลอัตโนมัติ (0.18):** service `backup` เริ่มพร้อม profile `tailscale`
  - ทุก 6 ชั่วโมงจะบันทึกฐานข้อมูลที่ `backups\<วันที่_เวลา>\beholder.sql` ไว้ในโฟลเดอร์ที่มี `compose.yaml` และเก็บชุดล่าสุดไว้ 28 ชุด (ประมาณ 1 สัปดาห์)
  - **ไฟล์ (0.20):** แผนที่ ภาพ และเพลงเก็บใน `backups\files` ชุดเดียว copy เฉพาะไฟล์ใหม่ ไฟล์ที่ลบจากโต๊ะย้ายไป `backups\files-deleted` และเก็บไว้อีก 7 วัน (`BEHOLDER_BACKUP_DELETED_DAYS`)
  - ปรับได้ด้วย `BEHOLDER_BACKUP_HOURS` และ `BEHOLDER_BACKUP_KEEP`
  - ดูผลได้ด้วย `docker compose -p project logs backup`
- สำรองข้อมูลทันที: `powershell -File scripts\backup.ps1` ได้ฐานข้อมูลกับ `maps.tar` ครบชุดในโฟลเดอร์วันที่
- **กู้คืน** จาก `backups\<วันที่_เวลา>` (หยุด app ก่อน):
  ```powershell
  docker compose -p project stop app
  Get-Content backups\<วันที่_เวลา>\beholder.sql -Raw | docker compose -p project exec -T db psql -U beholder -d beholder
  docker compose -p project start app
  # ไฟล์: copy ทุกไฟล์ใน backups\files กลับเข้า volume
  docker compose -p project cp backups\files\. app:/data/maps/
  ```
  - backup จากก่อน 0.20 มี `maps.tar` อยู่ในโฟลเดอร์วันที่: `docker compose -p project cp backups\<วันที่_เวลา>\maps.tar app:/tmp/maps.tar` แล้ว `docker compose -p project exec app tar -C /data -xf /tmp/maps.tar`
- หยุด: `docker compose -p project --profile tailscale stop` (ห้าม `down -v`)
