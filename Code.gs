/**
 * Google Apps Script backend cho EN4 HK1 Review Web App.
 * Trien khai:
 *   1. Mo https://script.google.com -> Tao du an moi -> Dan toan bo code nay.
 *   2. Dien CONFIG.DRIVE_FOLDER_ID va CONFIG.ACCESS_KEY (ma bi mat ngan/4 so).
 *   3. Deploy -> New deployment -> Web app:
 *        - Execute as: Me (de giu thu muc Drive rieng tu neu muon)
 *        - Who has access: Anyone (van duoc bao ve bang ACCESS_KEY)
 *   4. Chep URL /exec dan vao config cua trang HTML5.
 *   Luu y bao mat: KHONG chia se link GitHub Pages / URL exec rong rai.
 */
const CONFIG = {
  DRIVE_FOLDER_ID: 'REPLACE_WITH_YOUR_DRIVE_FOLDER_ID',
  ACCESS_KEY: '1234', // Doi thanh ma rieng truoc khi deploy
  SHEET_NAME: 'EN4_log',
  AUDIO_SUBFOLDER: 'EN4_recordings'
};

function getOrCreateFolder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function getOrCreateSheet_(folder) {
  const files = folder.getFilesByName(CONFIG.SHEET_NAME);
  if (files.hasNext()) {
    const f = files.next();
    return SpreadsheetApp.openById(f.getId()).getSheets()[0];
  }
  const ss = SpreadsheetApp.create(CONFIG.SHEET_NAME);
  const ssFile = DriveApp.getFileById(ss.getId());
  folder.addFile(ssFile);
  DriveApp.getRootFolder().removeFile(ssFile);
  const sheet = ss.getSheets()[0];
  sheet.setName('Log');
  sheet.appendRow([
    'server_time', 'session_id', 'event_type', 'stage', 'item_id',
    'draft_checked', 'hint_used', 'think_sec', 'answer_given',
    'is_correct', 'loop_round', 'needs_dad_call', 'audio_url', 'note'
  ]);
  return sheet;
}

function doGet(e) {
  const key = (e && e.parameter && e.parameter.k) || '';
  if (key !== CONFIG.ACCESS_KEY) {
    return jsonOut_({ ok: false, error: 'unauthorized' });
  }
  return jsonOut_({ ok: true, status: 'EN4 backend ready' });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut_({ ok: false, error: 'empty_body' });
    }
    const payload = JSON.parse(e.postData.contents);
    if ((payload.access_key || '') !== CONFIG.ACCESS_KEY) {
      return jsonOut_({ ok: false, error: 'unauthorized' });
    }

    const folder = DriveApp.getFolderById(CONFIG.DRIVE_FOLDER_ID);
    const sheet = getOrCreateSheet_(folder);
    let audioUrl = '';

    // Upload file ghi am Nhip 4 / Vong lap 2 (base64 .webm)
    if (payload.audio_base64) {
      const audioFolder = getOrCreateFolder_(folder, CONFIG.AUDIO_SUBFOLDER);
      const safeStep = String(payload.item_id || payload.stage || 'step').replace(/[^a-zA-Z0-9_-]/g, '');
      const attempt = String(payload.loop_round || 0).replace(/[^0-9]/g, '');
      const ts = Utilities.formatDate(new Date(), 'Asia/Ho_Chi_Minh', 'yyyyMMdd_HHmmss');
      const mime = payload.audio_mime || 'audio/webm';
      const ext = mime.indexOf('mp4') >= 0 ? 'm4a' : (mime.indexOf('ogg') >= 0 ? 'ogg' : 'webm');
      const fileName = `EN4_${ts}_${safeStep}_r${attempt}.${ext}`;
      const bytes = Utilities.base64Decode(payload.audio_base64);
      const blob = Utilities.newBlob(bytes, mime, fileName);
      const created = audioFolder.createFile(blob);
      audioUrl = created.getUrl();
    }

    sheet.appendRow([
      new Date(),
      payload.session_id || '',
      payload.event_type || 'event',
      payload.stage || '',
      payload.item_id || '',
      payload.draft_checked ? 'YES' : 'NO',
      payload.hint_used ? 'YES' : 'NO',
      payload.think_sec || '',
      payload.answer_given || '',
      payload.is_correct === true ? 'TRUE' : (payload.is_correct === false ? 'FALSE' : ''),
      payload.loop_round || 0,
      payload.needs_dad_call ? 'RED_FLAG' : '',
      audioUrl,
      payload.note || ''
    ]);

    return jsonOut_({ ok: true, audio_url: audioUrl });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
