# Web dashboard va database

Ung dung nay nhan MQTT telemetry tu ESP32, luu moi ban tin vao SQLite va hien thi
du lieu moi nhat/lich su tren dashboard. Dashboard cung co the gui lenh MQTT
tu web toi ESP32 de doi che do, bat/tat bom va thay nguong.

## Chay ung dung

Can Node.js 22.13 tro len (SQLite dung module co san `node:sqlite`) va MQTT
broker co the truy cap tu may chay web.

```sh
cd web
npm install
cp .env.example .env
npm start
```

Mo `http://localhost:3000`. Khi chua dang nhap, web se tu dong chuyen den trang
`/login`. Dang nhap voi tai khoan mac dinh `WEB_USERNAME=fucon`,
`WEB_PASSWORD=furina` (co the doi trong `.env`) de xem du lieu va dieu khien
thiet bi; toan bo trang dashboard va cac API du lieu/dieu khien deu yeu cau
phien dang nhap hop le (cookie `HttpOnly`). Sua `MQTT_URL`, `MQTT_USERNAME` va
`MQTT_PASSWORD` trong `.env` neu broker khac; mac dinh URL la
`mqtt://172.172.12.24:1883`. `MQTT_URL` phai tro toi cung broker voi
`MQTT_HOST` trong firmware.

Database telemetry duoc tao tu dong tai `web/data/plant-data.sqlite` va database
tai khoan nguoi dung duoc tao tu dong tai `web/data/users.sqlite` (cau hinh bang
`USERS_DATABASE_PATH`). Mat khau nguoi dung duoc bam bang `scrypt` kem salt ngau
nhien va phien dang nhap duoc luu trong `users.sqlite` de nhieu nguoi co the dang
nhap dong thoi. Khi khoi chay lan dau, he thong tu dong tao tai khoan quan tri
mac dinh `fucon` / `furina`; quan tri vien co the them/doi mat khau/xoa nguoi
dung ngay tren giao dien dashboard. Thu muc `data` va file `.env` khong duoc dua
len git. Dashboard va MQTT khong co ma hoa TLS mac dinh: chi chay tren mang tin
cay/VPN, khong mo cong server ra Internet. Cau hinh ACL tren broker de ESP32 chi
publish telemetry/status va subscribe lenh; web chi subscribe telemetry/status va
publish lenh.

## Dua web len Internet bang domain rieng

De web chay lien tuc va truy cap tu bat ky dau, can mot VPS/Linux server co IP
cong khai (hoac hosting Node.js ho tro Node 22.13+ va SQLite persistent), domain
cua ban, va MQTT broker ma ca VPS va ESP32 deu ket noi duoc.

1. Tro ban ghi DNS `A` cua `www.tenmien-cua-ban` den IP cong khai cua VPS. Neu
   co ban ghi `AAAA`, chi khai bao neu VPS thuc su co IPv6 hoat dong.
2. Cai Node.js 22.13+, Caddy, Git tren VPS. Deploy thu muc `web` len VPS, chay
   `npm ci --omit=dev`, tao `.env` voi `PORT=3000`,
   `DATABASE_PATH=/var/lib/auto-water-plants/plant-data.sqlite`,
   `MQTT_URL=mqtts://dia-chi-broker:8883`, tai khoan broker va `CONTROL_TOKEN`
   moi. Tao thu muc database va cap quyen ghi cho user chay app. Khong dung lai
   token mau; `.env` khong duoc commit/public.
3. Chay ung dung nhu service `systemd` de tu khoi dong lai sau reboot. Caddy
   co the dung cau hinh:

   ```caddy
   www.tenmien-cua-ban {
       reverse_proxy 127.0.0.1:3000
   }
   ```

   Thay ten mien truoc khi nap cau hinh. Caddy lay HTTPS certificate tu dong khi
   DNS dung va cong 80/443 duoc mo. Chi mo cong 80/443 tu Internet; chan cong
   3000 va cong MQTT khong TLS. Kiem tra firewall cua VPS va router.
4. Mo `https://www.tenmien-cua-ban`. De giu database sau khi update/redeploy,
   giu file SQLite o `DATABASE_PATH` tren volume persistent va sao luu dinh ky.

**MQTT la phan rieng voi domain web.** Cau hinh hien tai mac dinh dung broker
dia chi noi bo, nen VPS ngoai Internet khong the truy cap no. Muon ESP32 gui du
lieu tu bat ky mang nao, can MQTT broker cong khai/managed co TLS, tao credential
va ACL rieng cho ESP32 va web, sau do dat `MQTT_URL=mqtts://...` o web. Firmware
hien tai dang dung MQTT khong TLS va dia chi `MQTT_HOST` trong firmware; khong
mo port MQTT khong ma hoa ra Internet. Can cau hinh broker co TLS va CA certificate
cho ESP32 truoc khi dung dieu khien qua Internet. Neu chua co MQTT TLS, chi cho
web va ESP32 ket noi broker tren mang LAN/VPN tin cay; domain web mot minh khong
lam broker LAN truy cap duoc.

Trang doi Wi-Fi cua ESP32 la trang noi bo rieng, khong phai dashboard public:
ket noi AP `PlantSetup-...` do ESP32 phat, lay mat khau AP trong Serial Monitor,
mo `http://192.168.4.1`, nhap Wi-Fi moi. Mat khau AP moi duoc tao moi lan khoi
dong; khong publish trang cau hinh nay len Internet.

## Luong du lieu

ESP32 publish JSON len topic `plant/<plantId>/telemetry`, vi du
`plant/1/telemetry`. Backend dang ky topic `plant/+/telemetry` va luu cac truong
`soil`, `soil_raw`, `soil_init_ok`, `soil_ok`, `soil_real`, `temp`, `hum`,
`dht_ok`, `water_ok`, `pump_gpio_ok`, `oled_ok`, `pump`, `mode`, `low`, `high`,
`alerts` cung thoi diem nhan. Cac truong khong co trong payload duoc luu la
`NULL`. Firmware hien tai chua doc DHT22 va cam bien muc nuoc; hai truong trang
thai do se la `null`, khong dong nghia voi linh kien bi hong. `soil_real=false`
cho biet gia tri soil dang mo phong/ghi de, khong phai mau cam bien that.
Neu mot ngoai vi loi khoi tao, firmware van thu ket noi mang de gui telemetry
chan doan nhung khong chay dieu khien bom; API cung tu choi lenh cho den khi soil
ADC, GPIO bom va OLED bao san sang.

ESP32 publish trang thai ket noi co retained len `plant/<plantId>/status`:
`online` khi MQTT ket noi va `offline` neu mat ket noi (Last Will). Backend
theo doi topic nay de hien thi ESP32 online/offline. Cac trang thai GPIO bom,
OLED va cam bien duoc luu theo tung ban tin telemetry.
`pump_on` va `pump_gpio_ok` la trang thai logic/cau hinh GPIO firmware, khong
phai cam bien do dong co bom that su quay; muon xac nhan luu luong nuoc can them
cam bien phan hoi (vi du cam bien dong chay).

Lenh dieu khien publish den cac topic ESP32 da subscribe:

| Topic | Payload | Tac dung |
|---|---|---|
| `plant/1/cmd/mode` | `auto` hoac `manual` | Doi che do |
| `plant/1/cmd/pump` | `on`, `off`, `reset` | Dieu khien bom/reset khoa bom |
| `plant/1/cmd/threshold` | `{"low":30,"high":60}` | Cap nhat nguong % |

Bat bom thu cong chi duoc chap nhan khi dang o mode `manual`. O mode `auto`,
backend web doc trang thai dat moi nhat trong SQLite database (`soil_status`:
`dry` / `moist` / `wet` / `error`) va tu dong publish lenh `plant/<plantId>/cmd/pump`
(`on` hoac `off`) quay lai ESP32-S3 de board dieu khien bom; dashboard se khoa
hai nut bat/tat tay. Lenh web chi bao la da publish len broker, khong phai xac
nhan da thuc thi; doi telemetry tiep theo de kiem tra trang thai bom/nguong thuc te.

API:

- `GET /login` — giao dien dang nhap web.
- `POST /api/auth/login` — dang nhap bang JSON `{ "username", "password" }`,
  cap cookie phien `HttpOnly` khi hop le.
- `POST /api/auth/logout` — huy phien va dang xuat.
- `GET /api/auth/me` — kiem tra trang thai dang nhap hien tai.
- `GET /api/users` — xem danh sach tai khoan trong `users.sqlite` (chi `admin`).
- `POST /api/users` — them tai khoan moi `{ "username", "password", "role" }` (chi `admin`).
- `PATCH /api/users/:id/password` — doi mat khau tai khoan (chi `admin`).
- `DELETE /api/users/:id` — xoa tai khoan va huy phien dang nhap cua tai khoan do (chi `admin`).
- `GET /api/telemetry/latest` — ban tin moi nhat (yeu cau dang nhap); tuy chon `?plantId=1`.
- `GET /api/telemetry/history?limit=100` — lich su (yeu cau dang nhap); `limit` tu 1 den 500 va
  co the loc bang `plantId`.
- `GET /api/control/history?limit=20` — lich su lenh dieu khien bom tu Web (tu
  dong tu DB va thu cong) gui toi ESP32 (yeu cau dang nhap).
- `GET /api/status?plantId=1` — ket noi broker, trang thai online/offline cua
  ESP32 va quyet dinh kiem tra DB gan nhat (yeu cau dang nhap).
- `POST /api/commands` — gui lenh (yeu cau phien dang nhap hop le) voi JSON gom
  `plantId`, `command`, `value`; dashboard tu tao request nay.
- `GET /api/csv/status` — trang thai ghi file CSV (`enabled`, `intervalSeconds`,
  `plantId`, `startTime`, `endTime`, `rowCount`, `fileSizeBytes`, `lastSavedAt`,
  `filePath`).
- `POST /api/csv/config` — bat/tat tu dong ghi CSV va cau hinh chu ky (giay),
  chau cay, khung gio (`HH:MM`). Luu ben vung trong SQLite.
- `POST /api/csv/save-now` — ghi ngay 1 dong telemetry moi nhat vao file CSV.
- `POST /api/csv/clear` — xoa noi dung file CSV (giu lai dong tieu de).
- `GET /api/csv/download?source=file|db` — tai file CSV da ghi (`web/data/plant-data.csv`,
  doi duong dan bang `CSV_PATH` trong `.env`) hoac xuat toan bo lich su tu SQLite DB.

Chay kiem tra MQTT parser/lenh bang `npm test`.

Tren dashboard, sau khi dang nhap dung tai khoan (`fucon` / `furina`), chon
`Chậu 1`. Chuyen sang **Thủ công** va bam **Áp dụng** truoc khi dung nut
bat/tat bom. De tu dong tuoi lai, chon **Tự động**. Cac truong nguong co the
cap nhat truc tiep; firmware ap dung den khi khoi dong lai. Trang thai bom duoc
xac nhan trong telemetry tiep theo, khong chi dua vao thong bao "da gui lenh".

Khi doi `PLANT_ID` trong firmware, chon dung `plantId` tren dashboard. Vi du
voi `PLANT_ID "1"`, firmware va web deu dung topic prefix `plant/1/`.
