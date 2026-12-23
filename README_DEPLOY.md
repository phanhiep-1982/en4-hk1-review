# Hướng dẫn hoàn thiện & triển khai (`en4-hk1-review`)

Mọi phần không cần API key đã dựng xong sẵn trong thư mục này (ảnh cắt đề cương đã duyệt, script Gemini TTS, 25 scene Manim, pipeline render MP4 đồng bộ audio, Web App HTML5 `1366×768` không cuộn, `Code.gs`).

## 1. Chạy thử Web App cục bộ ngay (không cần chờ TTS)
```powershell
cd "d:\on thi anh van\en4-hk1-review"
python -m http.server 8000
```
Mở trình duyệt: `http://localhost:8000/?k=2026` (mã PIN mặc định là `2026`, đổi trong `config.json`).

## 2. Hoàn tất giọng đọc Gemini TTS & 25 video Manim (khi có `GEMINI_API_KEY`)
1. Đặt biến môi trường (hoặc tạo file `.env` trong `en4-hk1-review/`):
   ```powershell
   $env:GEMINI_API_KEY = "YOUR_KEY_HERE"
   ```
2. **Pretest giọng `Puck` trước:**
   ```powershell
   python generate_tts_gemini.py --mode pretest
   ```
   Nghe kiểm tra `tts_raw/pretest_EN-05.wav` và `tts_raw/pretest_EN-23.wav` (âm cuối `/t/`, `/s/`, tốc độ). Nếu nhanh, chạy lại với `--voice-en Kore`.
3. **Render 3 file batch WAV:**
   ```powershell
   python generate_tts_gemini.py --mode batch --batch all
   ```
4. **Cắt thành 72 file audio lẻ:**
   ```powershell
   python cut_tts_batch.py --batch all --noise-db -38 --min-sec 0.9
   ```
   Kiểm tra `audio_clips/qa_audio_report.csv` đủ 72/72 `OK`.
5. **Render trọn bộ 25 video MP4 có tiếng:**
   ```powershell
   python render_all_videos.py --all
   ```

## 3. Thu giọng thật của ba (thư mục `audio_clips/`)
- Bắt buộc: `audio_clips/DAD-01_wish.m4a` (màn hình chúc thi tốt).
- Khuyến khích: `audio_clips/DAD-Q1.m4a`, `DAD-Q2.m4a`, `DAD-Q3.m4a` (nếu chưa có, web tự hiển thị khung chữ `Ba nhắn:` + nút ghi âm).

## 4. Gắn Google Drive / Apps Script & GitHub Pages (tuỳ chọn)
1. Dán `Code.gs` lên `https://script.google.com`, điền `DRIVE_FOLDER_ID` và đổi `ACCESS_KEY`.
2. `Deploy → New deployment → Web app` (`Execute as: Me`, `Who has access: Anyone`).
3. Điền URL `/exec` và `access_key` mới vào `config.json`.
4. Push thư mục lên repo GitHub riêng (không đặt tên thật của bé trong tên repo/URL) và bật GitHub Pages.
