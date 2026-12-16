# เปิดโต๊ะให้เพื่อนเล่นผ่านอินเทอร์เน็ต (Tailscale Funnel · ฟรี)

ใช้ Tailscale ตัวที่สองที่รันใน Docker แยกจาก Tailscale ที่ติดตั้งบน Windows (ของที่ทำงานใช้ต่อได้ตามเดิม) · ถ้ามีโดเมนของตัวเอง ดู [Cloudflare Tunnel](#ใช้โดเมนของตัวเองผ่าน-cloudflare-tunnel-ทางหลักตั้งแต่-16-ธค-2026) ท้ายไฟล์ ซึ่งเร็วกว่า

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
- **สำรองข้อมูลอัตโนมัติ (0.18):** service `backup` เริ่มพร้อม profile `tailscale` หรือ `backup`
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

## ใช้โดเมนของตัวเองผ่าน Cloudflare Tunnel (ทางหลักตั้งแต่ 16 ธ.ค. 2026)

เร็วกว่า Funnel มาก เพราะ Cloudflare เก็บไฟล์ `/assets/*` ไว้ที่ edge ส่วนหน้าเว็บกับ API ไม่ถูก cache (`no-cache` / `private, no-store`) cloudflared รันเป็น compose project แยก (`beholder-tunnel`) ไม่อยู่ใน `compose.yaml` นี้

1. login ครั้งเดียว: `cloudflared tunnel login` แล้วเลือกโดเมน (`cert.pem` จะอยู่ใน `%USERPROFILE%\.cloudflared`)
2. สร้าง tunnel แล้วผูกชื่อเดียว: `cloudflared tunnel create beholder` และ `cloudflared tunnel route dns beholder table.example.com` (ไฟล์ credentials `<tunnel-id>.json` อยู่ข้าง `cert.pem` ห้ามนำเข้า git)
3. วาง `config.yml` กับ `compose.yaml` ไว้ในโฟลเดอร์เดียวกันนอก repo:

   ```yaml
   # config.yml
   tunnel: <tunnel-id>
   credentials-file: /etc/cloudflared/credentials.json
   no-autoupdate: true
   metrics: 0.0.0.0:2000
   ingress:
     - hostname: table.example.com
       service: http://host.docker.internal:3000
     - service: http_status:404
   ```

   ```yaml
   # compose.yaml
   name: beholder-tunnel
   services:
     cloudflared:
       image: cloudflare/cloudflared:2026.12.0
       command: ["tunnel", "--config", "/etc/cloudflared/config.yml", "run"]
       restart: unless-stopped
       extra_hosts: ["host.docker.internal:host-gateway"]
       volumes:
         - ./config.yml:/etc/cloudflared/config.yml:ro
         - ../<tunnel-id>.json:/etc/cloudflared/credentials.json:ro
       healthcheck:
         test: ["CMD", "cloudflared", "tunnel", "--metrics", "127.0.0.1:2000", "ready"]
         interval: 10s
   ```

4. ใน `.env` ของโต๊ะ ตั้ง `BEHOLDER_PUBLIC_ORIGIN=https://table.example.com` (ถ้ายังเปิด Funnel คู่กัน ให้คั่นสองที่อยู่ด้วยจุลภาค)
5. เปิดโต๊ะโดยไม่ใช้ Funnel: `docker compose -p project --profile backup up -d --build --wait` แล้วเปิด tunnel: `docker compose -p beholder-tunnel up -d --wait`
6. ปิด tunnel ชั่วคราว: `docker compose -p beholder-tunnel stop`

**เปิด Funnel กลับมา** (state และเครื่องใน tailnet ยังอยู่ใน volume `project_tailscale`): ใส่ origin ของ Funnel กลับใน `BEHOLDER_PUBLIC_ORIGIN` (คั่นด้วยจุลภาค) แล้วรัน `docker compose -p project --profile tailscale up -d --build --wait` ถ้าไม่ใช้ Funnel แล้ว ให้ใช้ `--profile backup` ทุกครั้ง เพราะ `--profile tailscale` จะเปิด Funnel ขึ้นมาอีก
