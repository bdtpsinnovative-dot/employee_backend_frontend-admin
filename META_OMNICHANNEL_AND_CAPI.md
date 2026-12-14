# คู่มือระบบ Omnichannel Chat, Meta Webhook Fallback & Meta Conversions API (CAPI)

เอกสารนี้สรุปสถาปัตยกรรม วิธีตั้งค่า และการแก้ปัญหาของระบบแชท HR Studio (`employee`) และ Webhook (`adminwallcraft`) เพื่อใช้อ้างอิงและส่งต่อให้ทีม

---

## 1. ภาพรวมการรับ–ส่งแชท (LINE / Facebook / Instagram)

- **Webhook รับข้อความขาเข้า (Realtime):**
  - **LINE (4 OA):** `https://admin.wallcraftthailand.com/api/webhooks/line?brand=<brand_slug>`
  - **Facebook / Instagram:** `https://admin.wallcraftthailand.com/api/webhooks/meta`
- **ส่งข้อความขาออก:**
  - Frontend (`ChatInbox.tsx`) เรียก `POST /api/chat/send` ที่ Go Backend (`employee-backend-4qte.onrender.com`)
  - Backend ยิงต่อไปยัง LINE Messaging API หรือ Meta Graph API (`v21.0`) และบันทึกสถานะ `sent` / `delivered` / `failed` พร้อม `external_message_id` และ `send_error`
  - มีปุ่ม **ยกเลิกการส่ง** (Abort + ลบข้อความค้าง) และ Timeout `25 วินาที`

---

## 2. กลไกกันแชทตกหล่น & กฎของ Meta ที่พบบ่อย

### 2.1 ตัวเก็บตก Meta Graph API (`MetaFallbackSync`)
- **ไฟล์:** `backend/internal/service/meta_sync_svc.go` (เริ่มต้นใน `http_serve.go`)
- **การทำงาน:** ทำงานเบื้องหลังทุก **3 นาที** ดึง 10 แชทล่าสุดของทุกเพจ Facebook/IG จาก `chat_channels` (ไม่ติดเงื่อนไข `is_active`) มาเทียบด้วย `external_message_id` และเวลา+เนื้อหา รองรับทั้งข้อความ, รูปภาพ, ไฟล์ และ `sticker`
- **หมายเหตุ Render:** แพ็กเกจ Free จะ spin down หากไม่มี traffic เกิน 15 นาที — ควรตั้ง Cron ยิง `GET https://employee-backend-4qte.onrender.com/ping` ทุก 10–14 นาทีเพื่อเลี้ยงให้เซิร์ฟเวอร์ตื่นตลอด และเนื่องจาก Render ปิด Auto-Deploy ไว้ หลัง `git push` ต้องกด **Manual Deploy -> Deploy latest commit**

### 2.2 ปัญหา Meta Business Agent (AI) แย่งคุมเธรด (`#10`)
- **อาการ:** Webhook ไม่เข้าทันที หรือกดส่งจาก HR Studio แล้วขึ้น `(#10) ไม่สามารถส่งข้อความได้เนื่องจากแอพอื่นกำลังควบคุมเธรดนี้อยู่`
- **การแก้ไขในระบบ:** `chat_notif_svc.go` จะยิง `POST /me/take_thread_control` ดึงสิทธิ์กลับมาแล้วส่งซ้ำให้อัตโนมัติทันที
- **การตั้งค่าแนะนำฝั่ง Meta:** ปิด **Meta Business Agent (AI)** ใน Meta Business Suite (`Inbox -> Meta Business Agent -> จัดการ -> ปิด`) และตั้ง App เป็น **Primary Receiver** ในหน้า `Facebook Page Settings -> Advanced Messaging`

### 2.3 แชทจากคอมเมนต์ใต้โพสต์ (`#551`)
- **อาการ:** Facebook สร้างห้องแชทจากคอมเมนต์ใต้โพสต์ แต่ส่งด้วย API กลับโดนบล็อกด้วย `(#551) ไม่สามารถติดต่อบุคคลนี้ได้ในขณะนี้`
- **การแก้ไขในระบบ:** `ChatInbox.tsx` จะแสดงแถบเตือนสีเหลืองเหนือช่องพิมพ์และ Popup แนะนำพร้อมปุ่ม **เปิด Meta Business** เพื่อเข้าไปทักครั้งแรกใน Meta Business Suite ก่อน (เมื่อลูกค้าตอบกลับแล้วจึงคุยต่อใน HR Studio ได้)

### 2.4 Instagram Direct Messages
- ต้องรอ Meta App Review อนุมัติสิทธิ์ `instagram_basic` และ `instagram_manage_messages` ก่อน จากนั้นเจน Access Token ใหม่มาใส่ใน `chat_channels`

### 2.5 ความเสถียรหน้าเว็บ (`Incremental Sync`)
- `ChatInbox.tsx` ใช้ `syncIncrementalChanges()` ดึงเฉพาะห้อง/ข้อความที่อัปเดตหลัง `lastConvSyncAt` เฉพาะตอน WebSocket ต่อใหม่, เน็ตกลับมา (`online`), หรือสลับกลับมาเปิดแท็บ (Cooldown `30 วินาที`) เพื่อไม่ให้กิน Egress

---

## 3. Meta Conversions API (CAPI) — ส่งยอดปิดการขายเข้า Meta Ads อัตโนมัติ

เมื่อทีมขายกดปุ่ม **`ปิดเคส / ปิดการขาย`** (`ปิดการขายได้` + กรอกยอดเงิน) บนแชท Facebook หรือ Instagram ใน HR Studio:

1. Frontend (`src/components/chat/ChatQAReviewModal.tsx`) บันทึกออเดอร์ลงฐานข้อมูล แล้วเรียก `POST /api/chat/meta-purchase`
2. Backend (`backend/internal/service/meta_capi_svc.go`) อ่านค่าตั้งค่า `settings.key = 'chat_meta_capi_config'` ตามแบรนด์
3. หากตั้งค่า `dataset_id` ไว้แล้ว ระบบจะยิง `POST https://graph.facebook.com/v21.0/{dataset_id}/events`:
   - `event_name`: `"Purchase"`
   - `action_source`: `"business_messaging"`
   - `messaging_channel`: `"messenger"` หรือ `"instagram"`
   - `user_data`: `{ "page_id": "<channel_id>", "page_scoped_user_id": "<PSID>" }`
   - `custom_data`: `{ "currency": "THB", "value": <amount> }`
   - `event_id`: `"hrstudio_<order_id>"` (กันนับยอดซ้ำ)

### วิธีตั้งค่าสำหรับทีมแอด / แอดมิน
1. เข้า **Meta Events Manager** (`business.facebook.com/events_manager2`) → เลือก Dataset / Pixel ของแบรนด์
2. คัดลอก **Dataset ID (Pixel ID)**
3. เปิดหน้า HR Studio → **ตั้งค่าแชท** → แท็บ **ช่องทางแชท** → กล่อง **Meta Conversions API**
4. วาง **Dataset ID** ของแต่ละแบรนด์ (ส่วนช่อง CAPI Access Token เว้นว่างได้หาก Page Token มีสิทธิ์ หรือใส่ Token ที่สร้างจาก Events Manager โดยตรง) แล้วกด **บันทึก CAPI**
5. *(หมายเหตุ: CAPI ส่งยอดเข้า Ads Manager เพื่อวัดผล ROAS โดยตรง ไม่ได้สร้างป้าย Mark as Paid ในหน้าแชท Meta Business Suite)*
