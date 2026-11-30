#line 1 "/mnt/c516e717-3d35-4f30-9cab-b8d7c2236cdf/Projects/Teamwork_exam/AP_CLONE/Auto_Water_Plants/scr/README.md"
# Ghi chu trong thu muc `scr`

## Khoi tao phan cung khi bat nguon

ESP32-S3 luon phat mot Wi-Fi cau hinh co ten `PlantSetup-<ma chip>` va mat khau
ngau nhien moi lan khoi dong; Serial Monitor 115200 baud in mat khau nay. Ket
noi dien thoai/may tinh vao AP do, mo `http://192.168.4.1`, nhap SSID va mat khau
Wi-Fi moi roi bam **Lưu và kết nối**. Cau hinh duoc luu trong NVS/Preferences
tren ESP32, khong can sua firmware hay nap lai. Trang cau hinh chi chap nhan
truy cap tu client dang ket noi truc tiep vao AP nay.

Truoc khi dieu khien bom, firmware kiem tra GPIO cua bom, cam bien dat dang
duoc cau hinh, LED, bus I2C/OLED va cau hinh Wi-Fi/MQTT. Neu mot buoc khoi tao
that bai, Serial Monitor (115200 baud) hien ten khoi bi loi va firmware dung,
khong vao vong dieu khien; LED do sang neu GPIO LED da khoi tao thanh cong.
Mat Wi-Fi hoac MQTT broker khong lam dung dieu khien cuc bo: ket noi mang van
duoc thu lai trong luc he thong hoat dong.

Mac dinh `SOIL_SIMULATION` dang bat, nen cam bien dat that khong duoc kiem tra
hay doc. Khi tat mo phong (`SOIL_SIMULATION 0`), firmware doc ADC GPIO 1 luc
khoi dong; gia tri ngoai khoang hop le duoc bao la loi cam bien dat.

## Gia lap cam bien dat

Gia tri mac dinh `SOIL_SIMULATION 1` trong `config.h` tao do am dat tu 20% len
70% roi giam ve 20% moi 120 giay. Firmware van ap dung nguong dieu khien may bom
binh thuong. Nguong mac dinh la bat bom duoi 30% va tat bom khi dat 60%.

Co the nhap gia tri thu cong qua Serial Monitor (baud 115200, gui dong moi):

- `soil 25` — giu do am dat gia lap o 25%.
- `soil 65` — thu nguong tat bom mac dinh.
- `soil auto` — quay lai gia lap tu dong; neu `SOIL_SIMULATION` la `0` thi doc
  cam bien dat that.
- `help` — hien lenh.

Lenh `soil` cap nhat dieu khien bom ngay khi dong lenh duoc nhan. Serial Monitor
in thoi gian xu ly (micro giay va mili giay), gia tri dat, trang thai bom truoc/
sau va che do dang chay. Chu ky cap nhat cam bien thuong la 250 ms.

**Can than:** che do nay co the bat L298N va may bom that. Ngat nguon bom hoac
thao tai khoi L298N khi thu neu khong muon bom chay. De doc cam bien dat that,
doi `SOIL_SIMULATION` thanh `0` va nap lai firmware.

## Thu thap du lieu soil de chon nguong

Khi `SOIL_SIMULATION 0`, Serial Monitor 115200 tu in moi giay ADC trung binh
16 lan doc, kiem tra ADC hop le (`50 < ADC < 4090`), cong thuc phan tram va
`soil_pct`. Neu ADC sat 0 hoac 4095, dong log bao khong hop le; kiem tra cam
bien, day noi vao GPIO 1, nguon va GND chung. ADC hop le khong dong nghia phan
tram da hieu chuan chinh xac.

Firmware dang de nguong mau trong `config.h`: `SOIL_LOW_DEFAULT 30` (bat bom
khi do am xuong duoi 30%) va `SOIL_HIGH_DEFAULT 60` (tat bom khi dat tu 60%
tro len). Day la gia tri khoi dau, khong phai nguong chuan cho moi loai dat.
Cam bien duoc quy doi theo hai moc ADC `SOIL_ADC_DRY` va `SOIL_ADC_WET`; cac moc
mac dinh 3200/1400 cung can hieu chuan lai bang cam bien va dat thuc te.

Cong thuc dang dung:

```text
soil_pct = constrain(
  (SOIL_ADC_DRY - raw_adc) * 100 / (SOIL_ADC_DRY - SOIL_ADC_WET),
  0, 100
)
```

`raw_adc` la trung binh 16 mau ADC. Voi moc mac dinh dry=3200 va wet=1400:
`soil_pct = constrain((3200 - raw_adc) * 100 / 1800, 0, 100)`. Dau do va dat
thuc te co the cho ADC khac; hay hieu chuan lai hai moc truoc khi tin vao %.

De ghi du lieu that:

1. Tat nguon bom hoac thao bom khoi mach de tranh bom chay bat ngo trong luc do.
2. Doi `SOIL_SIMULATION` thanh `0` trong `config.h`, nap lai firmware va mo
   Serial Monitor o 115200 baud. Dung lenh `soil auto` neu truoc do da ghi de
   do am bang lenh Serial.
3. Dat cam bien dung do sau va vi tri se su dung trong chau dat. Gui `csv on`.
   Sau dong tieu de, firmware xuat mot dong CSV moi moi giay. Gui `csv off` de
   dung ghi.
4. Sao chep phan tieu de va cac dong CSV vao Excel/Google Sheets, hoac luu
   output Serial thanh `.csv` roi import voi dau phan cach la dau phay.
5. Chi dung cac dong co `real_sensor=1` va `soil_ok=1`. `raw_adc` la ADC trung
   binh 16 mau; `soil_pct` la gia tri tinh tu hai moc hieu chuan hien tai.

Cac cot CSV: `time_ms` (thoi gian tu luc bat ESP32), `raw_adc`, `soil_pct`,
`soil_ok`, `real_sensor`, `pump_on`, `mode`, `low_pct`, `high_pct`. Khi mo phong
dang bat hoac do am bi ghi de bang lenh `soil <so>`, `real_sensor=0` va
`raw_adc=-1`; khong dung cac mau nay de hieu chuan cam bien.

Hieu chuan va chon nguong cho dat cua ban:

1. Dung cung mot cam bien, cung do sau/cach dat cam bien va cung cach nen dat.
   Lay nhieu mau o trang thai kho ma ban muon xem la "can tuoi", va o trang
   thai dat da tuoi du, de thoat nuoc va on dinh. Khong ngam dau do trong nuoc
   de thay cho dat am, vi gia tri do khong dai dien cho dat trong chau.
2. So sanh `raw_adc` cua cac mau. Neu cam bien cua ban co huong ADC nguoc voi
   mac dinh, sua `SOIL_ADC_DRY` va `SOIL_ADC_WET` theo so do thuc te (moc kho va
   am phai khac nhau), sau do nap lai va kiem tra `soil_pct`.
3. Chon `SOIL_LOW_DEFAULT` tu gia tri do am luc dat thuc su can tuoi; chon
   `SOIL_HIGH_DEFAULT` tu muc am dat mong muon sau khi tuoi. Dat
   `SOIL_HIGH_DEFAULT` cao hon `SOIL_LOW_DEFAULT` de tao khoang tre chong bom
   bat/tat lien tuc. Thu lai qua vai chu ky tuoi trong dung loai dat va loai cay.
4. Cap nhat hai hang `SOIL_LOW_DEFAULT`/`SOIL_HIGH_DEFAULT` trong `config.h` va
   nap lai. Co the thay doi nguong luc chay bang lenh MQTT `threshold`, voi
   payload JSON nhu `{"low":35,"high":55}`.

Khong the dua ra mot cap nguong "chinh xac nhat" chi tu ma nguon: nguong phu
thuoc vao dau do, cach lap dat, loai dat/hon hop va loai cay. Hay giu lai CSV
theo tung lo dat va ghi chu trang thai thuc te cua cay/lan tuoi de chon nguong
co co so.

## Nhiet do DHT22

Hien tai firmware khong doc nhiet do tu DHT22. `sensor_read()` chi doc do am
khong khi; `SensorData.temp` duoc giu o gia tri `NAN`, nen MQTT van gui truong
`"temp": null` de khong lam thay doi cau truc telemetry hien tai. OLED hien
`Nhiet: de sau`.

Khi muon su dung nhiet do sau nay:

1. Trong `sensor.cpp`, doc `dht.readTemperature()` va cap nhat `out.temp`.
2. Kiem tra gia tri nhiet do hop le. Neu `dht_ok` duoc dung chung cho do am va
   nhiet do, can thong nhat cach xu ly khi mot trong hai gia tri loi.
3. Trong `display.cpp`, thay dong `Nhiet: de sau` bang hien thi `s.temp`.
4. Kiem tra truong `temp` trong telemetry o `data_sender.cpp` va bien `temp`
   tren dashboard/MQTT consumer.
